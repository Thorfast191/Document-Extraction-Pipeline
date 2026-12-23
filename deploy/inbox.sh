#!/bin/bash
# Runs one environment on this server.
#
#   inbox.sh <staging|production> deploy      build this folder's code and switch to it,
#                                             or apply changed settings if it runs already
#   inbox.sh <env> rollback                   back to the version before
#   inbox.sh <env> status                     what runs, and what is wrong
#   inbox.sh <env> logs [service]
#   inbox.sh <env> company "Name" owner@example.com
#   inbox.sh <env> admin add|remove <email>   who may open the admin pages
#   inbox.sh <env> test-email                 checks that alerts reach you
#   inbox.sh staging attack                   the attack tests, against the running site
#   inbox.sh <env> backup                     make one now
#   inbox.sh <env> backups                    list them
#   inbox.sh <env> restore <name> <key-file>  REPLACES the data of this environment
#
# Everything lives in INBOX_HOME (/srv/invoice-inbox). Nothing outside it is touched, and in Docker
# only things named invoice-inbox.
set -euo pipefail

env=${1:-} command=${2:-}
case "$env" in staging | production) ;; *) echo "Say which environment: staging or production." >&2; exit 2 ;; esac
shift 2 || { sed -n '4,15s/^#   //p' "$0" >&2; exit 2; }

code=$(cd "$(dirname "$0")/.." && pwd)
home=${INBOX_HOME:-/srv/invoice-inbox}/$env
settings=$home/settings

fail() { echo "$*" >&2; exit 1; }
[ -f "$settings" ] || fail "There is no $settings. See deploy/settings.example."
[ -z "$(find "$settings" -perm +077 2>/dev/null || find "$settings" -perm /077)" ] || fail "Other users can read $settings. Run: chmod 600 $settings"
! grep -nE '^[A-Z_]+=.*<[^@>]*>' "$settings" | sed 's/=.*//' | grep . || fail "These settings are not filled in yet."

setting() { sed -n "s/^$1=//p" "$settings" | tail -1; }
state() { cat "$home/$1" 2>/dev/null || true; } # "current" and "previous": <version> <folder with its code>

# compose_for <version> <folder> <arguments>
compose_for() {
  local version=$1 folder=$2
  shift 2
  INBOX_ENV=$env INBOX_TAG=$version docker compose --env-file "$settings" --file "$folder/deploy/compose.yaml" "$@"
}
running() {
  local version folder
  read -r version folder <<<"$(state current)" || true
  [ -n "$version" ] || fail "Nothing has been deployed to $env yet."
  compose_for "$version" "$folder" "$@"
}

# Starts a version and makes sure it keeps running. A part that crashes again and again is restarted
# by Docker each time, and would look fine for a moment.
start() {
  local before after
  compose_for "$1" "$2" up --detach --wait --wait-timeout 180 --remove-orphans || return 1
  before=$(restarts "$1" "$2")
  sleep 10
  after=$(restarts "$1" "$2")
  [ -n "$after" ] && [ "$before" = "$after" ] && ! grep -q false <<<"$after"
}
restarts() {
  compose_for "$1" "$2" ps --all --quiet web worker monitor | sort |
    xargs docker inspect --format '{{.Name}} {{.RestartCount}} {{.State.Running}}'
}

# Builds in a builder of our own. It has limits, so a deploy does not slow down other projects on this
# server, and its cache is kept small without touching theirs.
build() {
  docker buildx inspect invoice-inbox >/dev/null 2>&1 ||
    docker buildx create --name invoice-inbox --driver docker-container \
      --driver-opt "image=moby/buildkit:v0.35.2,memory=3g,memory-swap=3g,cpu-period=100000,cpu-quota=200000" >/dev/null
  docker buildx build --builder invoice-inbox --load --quiet "$@"
}
finish_build() {
  docker buildx prune --builder invoice-inbox --force --max-used-space 5gb >/dev/null
  docker buildx stop invoice-inbox
}

one_at_a_time() {
  mkdir "$home/lock" 2>/dev/null || fail "Another deploy or restore is running. If not, remove $home/lock."
  trap 'rmdir "$home/lock"' EXIT
}

deploy() {
  local version old_version old_folder
  version=$(cat "$code/VERSION" 2>/dev/null || git -C "$code" rev-parse --short=12 HEAD)
  read -r old_version old_folder <<<"$(state current)" || true
  if [ "$version" = "$old_version" ]; then
    echo "== $version runs already. Applying the settings"
    prepare_database "$version" "$old_folder"
    start "$version" "$old_folder" || fail "It does not work with these settings. See: inbox.sh $env logs"
    echo "$env runs with the new settings."
    return
  fi
  if [ "$env" = production ] && [ -z "$(setting BACKUP_REMOTE)" ]; then fail "Production needs backups. Fill in BACKUP_REMOTE."; fi

  echo "== Building $version"
  build --file "$code/deploy/Dockerfile" --tag "invoice-inbox:$version" "$code"
  build --tag "invoice-inbox-backup:$version" "$code/deploy/backup"
  finish_build

  if [ -n "$old_version" ] && [ -n "$(setting BACKUP_REMOTE)" ]; then
    echo "== Making a backup"
    running run --rm --no-deps backup backup.sh
  fi

  echo "== Preparing the database"
  compose_for "$version" "$code" up --detach --wait db
  prepare_database "$version" "$code"

  echo "== Starting $version"
  if ! start "$version" "$code"; then
    compose_for "$version" "$code" logs --tail 20 web worker monitor >&2 || true
    [ -n "$old_version" ] || fail "$version does not work, and there is no earlier version to go back to."
    echo "== $version does not work. Going back to $old_version" >&2
    start "$old_version" "$old_folder" || fail "$old_version does not start either. $env IS DOWN. See docs/INCIDENT.md, part 2."
    fail "Not deployed. $env still runs $old_version."
  fi
  [ -z "$old_version" ] || echo "$old_version $old_folder" >"$home/previous"
  echo "$version $code" >"$home/current"
  remove_old_images
  echo "$env now runs $version."
}

prepare_database() {
  compose_for "$1" "$2" run --rm --workdir /app/packages/db admin sh -ec '
    node_modules/.bin/prisma migrate deploy
    node_modules/.bin/prisma db execute --file scripts/create-roles.sql --schema prisma/schema.prisma
    ../../apps/web/node_modules/.bin/tsx scripts/set-role-passwords.ts'
}

# Database changes only ever add things, so the version before still works with the newer database.
rollback() {
  local version folder
  read -r version folder <<<"$(state previous)" || true
  [ -n "$version" ] || fail "There is no earlier version."
  start "$version" "$folder" || fail "$version does not start. $env MAY BE DOWN. See docs/INCIDENT.md, part 2."
  local newer
  newer=$(state current)
  echo "$version $folder" >"$home/current"
  echo "$newer" >"$home/previous"
  echo "$env runs $version again."
}

# Keeps what either environment runs or could go back to.
remove_old_images() {
  local keep
  keep=$(cut -d' ' -f1 "${home%/*}"/*/current "${home%/*}"/*/previous 2>/dev/null || true) # no "previous" at first
  docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E '^invoice-inbox(-backup|-test)?:' | while read -r image; do
    grep -qxF "${image#*:}" <<<"$keep" || docker image rm "$image" >/dev/null || true
  done
}

restore() {
  local name=${1:-} key=${2:-} version folder answer
  [ -n "$name" ] && [ -f "$key" ] || fail "Use: inbox.sh $env restore <name from 'backups'> <file with the private key>"
  echo "This REPLACES every invoice, file and account in $env with the backup $name."
  read -r -p "Type $env to go on: " answer
  [ "$answer" = "$env" ] || fail "Nothing was changed."
  read -r version folder <<<"$(state current)"
  running stop web worker monitor backup
  running run --rm --no-deps -T restore restore.sh "$name" <"$key" || {
    start "$version" "$folder"
    fail "The restore did not work. The site is running again. Check its data."
  }
  # The backup may be older than the code, and it holds no database permissions.
  prepare_database "$version" "$folder"
  start "$version" "$folder"
  echo "$env is running with the data of $name. Delete the private key from this server now."
}

# Makes two companies, attacks one as the other through every route, and removes both.
attack() {
  [ "$env" = staging ] || fail "Only on staging."
  local version folder
  read -r version folder <<<"$(state current)" || true
  [ -n "$version" ] || fail "Nothing has been deployed to $env yet."
  build --target test --file "$folder/deploy/Dockerfile" --tag "invoice-inbox-test:$version" "$folder"
  finish_build
  # The tests compare all data before and after. The worker would change it by reading a file they upload.
  trap 'running start worker; rmdir "$home/lock"' EXIT
  running stop worker
  running run --rm --no-deps attack
}

case "$command" in
  attack) one_at_a_time; attack ;;
  deploy) one_at_a_time; deploy ;;
  rollback) one_at_a_time; rollback ;;
  restore) one_at_a_time; restore "$@" ;;
  status)
    echo "Version: $(state current | cut -d' ' -f1)"
    running ps --format 'table {{.Service}}\t{{.Status}}'
    running exec -T monitor node_modules/.bin/tsx scripts/monitor.ts --once
    ;;
  logs) running logs --tail 200 "$@" ;;
  company) running run --rm admin node_modules/.bin/tsx scripts/create-company.ts "$@" ;;
  admin) running run --rm admin node_modules/.bin/tsx scripts/set-operator.ts "$@" ;;
  test-email) running exec -T monitor node_modules/.bin/tsx scripts/monitor.ts --test-email ;;
  backup) running run --rm --no-deps backup backup.sh ;;
  backups) running run --rm --no-deps restore restore.sh list ;;
  *) sed -n '4,15s/^#   //p' "$0" >&2; exit 2 ;;
esac
