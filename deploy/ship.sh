#!/bin/bash
# From your own computer: sends the committed code to the server and deploys it there.
#   deploy/ship.sh user@server staging
#   deploy/ship.sh user@server staging rollback     (or any other command of inbox.sh)
set -euo pipefail
server=${1:?user@server} env=${2:?staging or production} command=${3:-deploy}
shift $(($# < 3 ? $# : 3))
cd "$(dirname "$0")/.."
home=${INBOX_HOME:-/srv/invoice-inbox}

if [ "$command" != deploy ]; then
  # The code that runs now knows how to manage itself.
  exec ssh -t "$server" "INBOX_HOME=$home \$(cut -d' ' -f2- $home/$env/current)/deploy/inbox.sh $env $command$([ $# -eq 0 ] || printf ' %q' "$@")"
fi

[ -z "$(git status --porcelain)" ] || { echo "Commit your changes first: only committed code is sent." >&2; exit 1; }
if [ "$env" = production ]; then
  [ "$(git branch --show-current)" = main ] || { echo "Production is deployed from main only." >&2; exit 1; }
  read -r -p "This changes the live product. Type production to go on: " answer
  [ "$answer" = production ] || exit 1
fi
version=$(git rev-parse --short=12 HEAD)
folder=$home/releases/$version
git archive HEAD | ssh "$server" "mkdir -p $folder && tar -xf - -C $folder && echo $version > $folder/VERSION"
ssh -t "$server" "INBOX_HOME=$home $folder/deploy/inbox.sh $env deploy"
