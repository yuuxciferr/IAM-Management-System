# IAM platform

A self-contained identity platform for an organisation: one place to manage people, groups, roles,
permissions and connected applications, with single sign-on for all of them. Everything runs in
Docker.

![Overview page of the admin console](docs/images/overview.png)

## What it does

- **Single sign-on** with OAuth 2.0 and OpenID Connect, including single logout and step-up to a
  second factor for sensitive applications.
- **People and groups** live in an LDAP directory. Accounts created in the console can sign in to
  every connected application and bind to the directory straight away.
- **Roles and permissions** for the console itself and for every connected application, with
  delegated administration that cannot be used to gain extra access.
- **Applications**: register web apps, public clients and services, define their permissions and
  rotate their secrets.
- **Monitoring**: sign-in activity, repeated failures, directory drift, and a tamper-evident audit
  trail of every administrative change.

## Start it

You need Docker with Compose 2.24 or later, about 4 GB of free memory and a POSIX shell (on Windows,
use Git Bash or WSL).

```sh
sh scripts/init.sh                      # creates .env and random secrets
docker compose up -d --build --wait     # the first build takes a few minutes
```

| Address | What it is |
| --- | --- |
| <https://console.iam.localhost:8443> | Admin console |
| <https://expenses.iam.localhost:8443> | Demo application that uses single sign-on |
| <https://mail.iam.localhost:8443> | Demo inbox that receives all outgoing mail |

Certificates come from a private authority, so the browser warns on the first visit.
[Trust the authority](docs/operations.md#certificates) to avoid that. Chrome, Edge and Firefox
resolve `*.localhost` on their own. If yours does not, add the names to your hosts file.

### Sign in

`platform-admin` has full control. Its password is in `secrets/platform_admin_password`. The first
sign-in asks for a new password and an authenticator app.

The demo organisation shows how delegated administration works. Everyone in it shares the password
in `secrets/demo_user_password`.

| Account | Role | What to try |
| --- | --- | --- |
| `karim.benali` | User and access administrator | Create people and roles, then try to raise your own access |
| `lina.moreau` | Helpdesk | Reset a password, then try to edit a profile |
| `omar.saidi` | Auditor | Read everything, change nothing |
| `elena.petrova` | Finance approver | Approve claims in the expenses app, which asks for a second factor |
| `david.okafor` | Employee | Open the console and be refused |

For an installation without demo data, set `COMPOSE_PROFILES=` and `DEMO_DATA=false` in `.env`
before the first start, along with your own organisation, base DN and mail server.

## How it fits together

```mermaid
flowchart LR
  browser([Browser]) -->|HTTPS| gateway
  subgraph docker [Docker]
    gateway[Gateway<br/>Caddy] --> api[API<br/>Fastify]
    gateway --> keycloak[Identity provider<br/>Keycloak]
    gateway --> expenses[Demo app]
    api -->|Admin API| keycloak
    api -->|groups, locks, drift| ldap[(Directory<br/>OpenLDAP)]
    api -->|sessions, audit| db[(PostgreSQL)]
    keycloak -->|LDAPS| ldap
    keycloak --> db
    expenses -->|tokens| keycloak
  end
```

Keycloak is the only source of truth for access. The API adds what Keycloak does not offer: rules for
delegated administration, directory-owned groups, an audit trail and one consistent interface.

- [Architecture](docs/architecture.md): services, identity synchronisation, authorization model, and
  the reasons behind the main decisions
- [Security](docs/security.md): trust boundaries, controls and known limits
- [Operations](docs/operations.md): configuration, backup and restore, upgrades, troubleshooting

## Work on it

Node 24 is needed on the host for development only.

```sh
npm ci
npm run lint && npm run typecheck && npm test
npx playwright install chromium
./scripts/e2e.sh        # starts a separate, empty installation, tests it and removes it
```

| Path | Contents |
| --- | --- |
| `apps/api` | Backend, database migrations and Keycloak provisioning |
| `apps/web` | Admin console (React) |
| `apps/expenses` | Demo application |
| `packages/contracts` | Permission catalogue, input rules and types shared by the API and the console |
| `deploy` | Images and configuration for the gateway, Keycloak, OpenLDAP and PostgreSQL |
| `tests/e2e` | Browser tests against the full stack |
