# Architecture

## Services

| Service | Responsibility | Reachable from |
| --- | --- | --- |
| `gateway` | TLS, security headers, static console files, routing. The only published port. | Outside |
| `api` | Admin API and the console's sign-in (backend for frontend) | Gateway |
| `keycloak` | Sign-in, sessions, tokens, users, roles, clients | Gateway (sign-in paths only), API |
| `openldap` | Directory of people and groups | Keycloak, API |
| `postgres` | One database for Keycloak, one for the API, each with its own login | Keycloak, API |
| `migrate`, `provision` | One-shot jobs that bring the schema and the realm to their declared state | None |
| `expenses`, `mailpit` | Demo profile only | Gateway |

`data` and `directory` are internal networks without a route to the outside. A service joins only the
networks it needs: the gateway cannot reach the database or the directory.

### Start-up

`migrate` and `provision` run on every `docker compose up` and are idempotent. Provisioning is code
(`apps/api/src/provision.ts`) rather than a realm export because an export is only imported once. It
reapplies the settings it owns, such as token lifetimes, flows and built-in roles, and leaves
everything administrators created alone.

## Identity synchronisation

Each fact has one owner, and writes go to that owner first.

| Fact | Owner | How it travels |
| --- | --- | --- |
| Profile, password | Directory | Changes in the console go through Keycloak, which writes to LDAP in the same request |
| Group structure | Directory | The API writes to LDAP, then asks Keycloak to import groups |
| Group membership | Directory | Keycloak reads and writes LDAP directly and keeps no copy of its own |
| Enabled or disabled | Keycloak | The API also locks the LDAP entry, so direct binds stop too |
| Second factors, sessions | Keycloak | Not stored in LDAP |
| Roles, permissions, applications | Keycloak | Not stored in LDAP |

Changes made directly in LDAP arrive within five minutes, and a full synchronisation runs daily. The
Directory page starts one on demand and lists drift: people or groups that exist on one side only.

`platform-admin` exists only in Keycloak. It can sign in and work while the directory is down.

## Authorization model

```
person ── member of ──> group ── carries ──> role ── bundles ──> permission
   └───────────────── granted directly ───────┘
```

- A **permission** is one action in one application, such as `expenses:approve`. It is a client role
  of that application in Keycloak.
- A **role** is a job, such as `expense-approver`. It is a composite realm role that bundles
  permissions from any number of applications.
- A **group** is a place in the organisation. Subgroups inherit the roles of their parents.

Tokens carry the resulting permissions, limited to the application they were issued for. Applications
check permissions and never need to know about roles or groups. The console works the same way: its
own permissions belong to the client `iam-api` and are listed in
`packages/contracts/src/permissions.ts`.

### Built-in roles

| Role | Purpose |
| --- | --- |
| `iam-super-admin` | Everything |
| `iam-user-admin` | Joiners, movers and leavers |
| `iam-access-admin` | Designs roles and groups, connects applications |
| `iam-helpdesk` | Passwords, second factors, sign-outs |
| `iam-auditor` | Reads everything, changes nothing |

### Delegation rules

Having a permission such as `roles:assign` is not enough. `apps/api/src/policy.ts` also applies:

1. Nobody can grant, or manage anyone who holds, console permissions they lack themselves. This
   covers people, groups, roles and the service accounts behind applications.
2. Nobody can change their own access, including through a role or group they hold.
3. Holders of Keycloak's own administration roles cannot be touched from the console at all.

The first rule stops a helpdesk agent from resetting an administrator's password and signing in with
it.

## Console sign-in

The console is a single-page application, but tokens never reach the browser. The API runs the
authorization code flow with PKCE and pushed authorization requests, stores the tokens encrypted, and
gives the browser a random session cookie. Services call the same API with a bearer token from the
client credentials grant.

Reads use the permissions in the current access token, which lives for at most five minutes. Before a
change, a token older than 15 seconds is refreshed, so a revoked role stops working for changes
almost immediately.

## Monitoring

- **Audit trail**: every change made through the API, successful or refused. Rows are numbered,
  timestamped and hash-chained by a database trigger.
- **Sign-in activity**: collected from Keycloak every five seconds and kept for a year. Includes
  administrative changes made directly in Keycloak, which would otherwise bypass the audit trail.

Audit entries also go to the API's output as JSON, ready for a log collector.

## Decisions

| Decision | Why | Cost |
| --- | --- | --- |
| Use Keycloak's Admin API, no copy of users or roles in our database | Two stores of access drift apart, and the wrong one eventually wins | List pages depend on Keycloak's speed |
| Backend for frontend | A script injected in the console cannot steal tokens | The API keeps sessions |
| LDAP owns groups | Legacy applications that only speak LDAP see the same groups | A group change touches two systems. If the second step fails, the next synchronisation completes it |
| Permissions as client roles | Keycloak resolves inheritance and puts the result in tokens, with no custom plug-in | A person's permissions must fit in a token |
| Own OpenLDAP image | Bitnami no longer maintains a free one. Ubuntu packages receive security updates | We maintain one entrypoint script |
| PostgreSQL for sessions and audit | Already there for Keycloak | A very large installation would want a separate instance |
| One Keycloak instance | Fits one Docker host | No high availability. See [Operations](operations.md#limits) |
