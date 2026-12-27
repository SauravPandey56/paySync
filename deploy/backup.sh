#!/bin/sh
# Takes an encrypted backup at start and then every BACKUP_INTERVAL_HOURS. Only the holder of the age identity can
# read one: this server has just the public key. "backup.sh check" is the health check.
set -eu
set -o pipefail
umask 077
dir=/backups
hours=${BACKUP_INTERVAL_HOURS:-24}
days=${BACKUP_KEEP_DAYS:-14}

if [ "${1:-}" = check ]; then
  # Two hours of slack, so a slow dump does not count as a missed one.
  test -n "$(find "$dir" -name 'paysync-*.dump.age' -mmin "-$((hours * 60 + 120))" | head -n 1)"
  exit
fi

trap 'exit 0' TERM INT
while :; do
  file="$dir/paysync-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
  if pg_dump --format=custom --no-owner --no-privileges "$BACKUP_DATABASE_URL" | age --recipient "$BACKUP_AGE_RECIPIENT" --output "$file.part"; then
    mv "$file.part" "$file"
    echo "backup written: $(basename "$file"), $(wc -c < "$file") bytes"
    # Old ones go only after a new one exists.
    find "$dir" -name 'paysync-*.dump.age' -mtime "+$days" -delete
    wait=$((hours * 3600))
  else
    rm -f "$file.part"
    echo "backup FAILED, trying again in 10 minutes" >&2
    wait=600
  fi
  sleep "$wait" & wait $! || true
done
