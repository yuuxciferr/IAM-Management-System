#!/bin/sh
# Starts a separate, empty installation next to any existing one, runs the end-to-end tests
# against it and removes it again. Needs Node 24 and the npm dependencies on the host.
set -eu
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=iam-e2e HTTPS_PORT="${E2E_PORT:-9443}" IAM_DOMAIN=iam.localhost
export COMPOSE_PROFILES=demo DEMO_DATA=true CONSOLE_REQUIRE_MFA=true LDAP_BASE_DN=dc=example,dc=org
export SMTP_HOST=mailpit SMTP_PORT=1025 SMTP_FROM=iam@example.org SMTP_STARTTLS=false SMTP_USER=

sh scripts/init.sh
cleanup() {
  status=$?
  [ "$status" -eq 0 ] || docker compose logs --tail 80 api keycloak openldap gateway provision || true
  docker compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -f tests/e2e/.accounts.json
  exit "$status"
}
trap cleanup EXIT INT TERM
rm -f tests/e2e/.accounts.json
docker compose up --detach --build --wait gateway api keycloak openldap postgres expenses mailpit
npx playwright test -c tests/e2e/playwright.config.ts "$@"
