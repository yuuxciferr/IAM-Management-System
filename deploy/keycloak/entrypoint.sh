#!/bin/bash
# Keycloak has no *_FILE variables, so secrets are read here instead of being visible
# in the compose file or in "docker inspect".
set -euo pipefail
export KC_DB_PASSWORD="$(< /run/secrets/keycloak_db_password)"
export KC_BOOTSTRAP_ADMIN_CLIENT_SECRET="$(< /run/secrets/keycloak_bootstrap_secret)"
exec /opt/keycloak/bin/kc.sh "$@"
