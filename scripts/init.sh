#!/bin/sh
# Creates .env and one random secret per consumer. Safe to re-run: existing values are kept.
set -eu
cd "$(dirname "$0")/.."

random() { LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c "$1"; }
create() {
  if [ -s "secrets/$1" ]; then return; fi
  printf '%s' "$2" > "secrets/$1"
  # Containers run as different non-root users, so files are readable and the directory is not.
  chmod 0644 "secrets/$1"
  echo "created secrets/$1"
}

[ -f .env ] || { cp .env.example .env; echo "created .env"; }
mkdir -p secrets
chmod 0700 secrets

for name in postgres_password keycloak_db_password iam_owner_db_password iam_app_db_password \
  keycloak_bootstrap_secret ldap_admin_password ldap_keycloak_password ldap_console_password \
  oidc_console_secret oidc_service_secret oidc_expenses_secret; do
  create "$name" "$(random 40)"
done
create session_key "$(random 64)"
create platform_admin_password "Ad1-$(random 20)"
create demo_user_password "De1-$(random 16)"
