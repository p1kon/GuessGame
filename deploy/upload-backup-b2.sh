#!/bin/sh
set -eu
umask 077
export LC_ALL=C

cd "${BACKUP_DIRECTORY:?}"
backup=
for checksum in guessgame-*.sqlite.sha256; do
    if printf '%s\n' "$checksum" | grep -Eq '^guessgame-[0-9]{17}-[a-f0-9-]{36}\.sqlite\.sha256$'; then
        backup=${checksum%.sha256}
    fi
done
test -n "$backup"
sha256sum --check --status "$backup.sha256"

staging=$(mktemp -d)
trap 'rm -f "$staging/backup.age"; rmdir "$staging"' EXIT
age --encrypt -R "$CREDENTIALS_DIRECTORY/recipient" -o "$staging/backup.age" "$backup"
object="$backup.$(cat /proc/sys/kernel/random/uuid).age"
rclone --config "$CREDENTIALS_DIRECTORY/rclone.conf" copyto --immutable "$staging/backup.age" "${B2_BACKUP_DESTINATION:?}/$object"
printf 'Uploaded encrypted backup: %s\n' "$object"
