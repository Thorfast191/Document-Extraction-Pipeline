#!/bin/sh
# Prints settings.example with new random passwords. Send the output to a file only you can read:
#   umask 077; sh deploy/new-settings.sh > <INBOX_HOME>/staging/settings
set -eu
if [ -t 1 ]; then
  echo "This prints passwords. Send it to a file: sh deploy/new-settings.sh > <file>" >&2
  exit 1
fi
while IFS= read -r line; do
  case "$line" in
    *'=<random>') printf '%s=%s\n' "${line%%=*}" "$(openssl rand -hex 32)" ;;
    *) printf '%s\n' "$line" ;;
  esac
done <"$(dirname "$0")/settings.example"
