#!/bin/bash
# Makes one encrypted backup of the database and the files, and stores it on another machine.
#   backup.sh          now
#   backup.sh daily    every day at BACKUP_HOUR (UTC), and an hour later again if it failed
# Only the owner's private key can open it. That key is not on this server.
set -euo pipefail

for name in BACKUP_REMOTE BACKUP_PUBLIC_KEY BACKUP_KEEP_DAYS; do
  if [ -z "${!name:-}" ]; then
    echo "Backups are not set up: $name is empty." >&2
    [ "${1:-}" = daily ] && exec sleep infinity # the monitor keeps reporting it
    exit 1
  fi
done

if [ "${1:-}" = daily ]; then
  trap 'exit 0' TERM INT
  while true; do
    seconds=$(($(date -u -d "today ${BACKUP_HOUR:-2}:00" +%s) - $(date +%s)))
    [ "$seconds" -gt 0 ] || seconds=$((seconds + 86400))
    sleep "$seconds" & wait $!
    # A process of its own: bash ignores `set -e` for anything called inside a condition.
    until "$0"; do
      echo "The backup failed. Trying again in an hour." >&2
      sleep 3600 & wait $!
    done
  done
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
name="$(date -u +%Y-%m-%dT%H%M%SZ).tar.age"

pg_dump --format=custom --file="$work/db.dump"
# Uploaded under another name first: a half-finished backup must never look like a good one.
# tar's exit code 1 means a file changed or went away meanwhile. That invoice is newer than the database copy.
{ tar --create --file=- --directory="$work" db.dump --directory=/data storage || [ $? -eq 1 ]; } |
  age --recipient "$BACKUP_PUBLIC_KEY" |
  rclone rcat --quiet "$BACKUP_REMOTE/$name.partial"
rclone moveto --quiet "$BACKUP_REMOTE/$name.partial" "$BACKUP_REMOTE/$name"
bytes=$(rclone lsf --format s "$BACKUP_REMOTE/$name")
[ "$bytes" -gt 1000 ]

# Old backups go only after a new one has arrived.
rclone delete --quiet --min-age "${BACKUP_KEEP_DAYS}d" --include '*.tar.age' --include '*.partial' "$BACKUP_REMOTE"

printf '{"finishedAt":"%s","bytes":%s}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$bytes" >/data/status/backup.json.new
mv /data/status/backup.json.new /data/status/backup.json
echo "Backup stored: $name ($bytes bytes)"
