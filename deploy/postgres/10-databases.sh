#!/bin/sh
# Keycloak and the console use separate databases and roles. The console's runtime role
# (iam_app) is not the schema owner, which is what lets migrations make the audit log append-only.
set -eu
secret() { cat "/run/secrets/$1"; }

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" \
  -v keycloak_pw="$(secret keycloak_db_password)" \
  -v owner_pw="$(secret iam_owner_db_password)" \
  -v app_pw="$(secret iam_app_db_password)" <<'SQL'
CREATE ROLE keycloak LOGIN PASSWORD :'keycloak_pw';
CREATE ROLE iam_owner LOGIN PASSWORD :'owner_pw';
CREATE ROLE iam_app LOGIN PASSWORD :'app_pw';
CREATE DATABASE keycloak OWNER keycloak;
CREATE DATABASE iam OWNER iam_owner;
REVOKE CONNECT ON DATABASE keycloak, iam FROM PUBLIC;
GRANT CONNECT ON DATABASE iam TO iam_app;
SQL
