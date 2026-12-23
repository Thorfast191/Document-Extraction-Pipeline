#!/bin/bash
# Puts a backup back: replaces the database and the files of this environment.
#   restore.sh list
#   restore.sh <name>    with the private key on standard input
set -euo pipefail

if [ "${1:-}" = list ]; then
  rclone lsf --include '*.tar.age' "$BACKUP_REMOTE" | sort
  exit
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
umask 077
cat >"$work/key"
# All of it is downloaded and opened before anything is replaced.
rclone cat "$BACKUP_REMOTE/$1" | age --decrypt --identity "$work/key" | tar --extract --file=- --directory="$work"
rm "$work/key"
pg_restore --file=/dev/null "$work/db.dump"

# Everything goes first, also tables that are newer than the backup. All in one transaction: if any of
# it fails, the database stays as it was.
{
  echo 'BEGIN; DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION pg_database_owner;'
  pg_restore --no-owner --no-privileges --file=- "$work/db.dump"
  echo 'COMMIT;'
} | psql --quiet --no-psqlrc --set=ON_ERROR_STOP=1 --output=/dev/null
find /data/storage -mindepth 1 -delete
cp -R "$work/storage/." /data/storage/
echo "Restored $1"
