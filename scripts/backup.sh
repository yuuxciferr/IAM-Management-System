#!/bin/sh
# Writes both databases and the directory to backups/<time>. Runs while the platform is in use.
# The secrets folder is not included: keep a copy of it somewhere else, encrypted.
set -eu
cd "$(dirname "$0")/.."
umask 077
target="backups/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$target"
for database in keycloak iam; do
  docker compose exec -T postgres pg_dump -U postgres --format=custom --create "$database" > "$target/$database.dump"
done
docker compose exec -T openldap slapcat -n 1 -F /srv/ldap/config -o ldif-wrap=no > "$target/directory.ldif"
for file in keycloak.dump iam.dump directory.ldif; do
  [ -s "$target/$file" ] || { echo "backup failed: $file is empty" >&2; exit 1; }
done
echo "$target"
