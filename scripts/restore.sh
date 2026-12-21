#!/bin/sh
# Replaces all data with a backup made by backup.sh. The secrets folder must be the one that
# belonged to the platform when the backup was made.
set -eu
[ "${2:-}" = "--yes" ] || { echo "usage: $0 backups/<time> --yes   (replaces ALL current data)" >&2; exit 2; }
source=$(cd "$1" && pwd)
cd "$(dirname "$0")/.."
for file in keycloak.dump iam.dump directory.ldif; do
  [ -s "$source/$file" ] || { echo "missing $source/$file" >&2; exit 1; }
done

docker compose stop gateway api expenses keycloak openldap 2>/dev/null || docker compose stop
docker compose up --detach --wait postgres
for database in keycloak iam; do
  docker compose exec -T postgres pg_restore -U postgres --dbname postgres --clean --if-exists --create \
    --exit-on-error < "$source/$database.dump"
done
# A first start creates the configuration and certificates that the data is loaded into.
docker compose up --detach --wait openldap
docker compose stop openldap
docker compose run --rm --no-deps -T --entrypoint sh openldap -c \
  'find /srv/ldap/data -mindepth 1 -delete && slapadd -n 1 -F /srv/ldap/config' < "$source/directory.ldif"
docker compose up --detach --wait
