# Operations

## Configuration

Settings live in `.env`, and each is explained in [`.env.example`](../.env.example). Apply a change
with `docker compose up -d --wait`.

`LDAP_BASE_DN`, `ORGANIZATION` in the directory, and `DEMO_DATA` are used when the directory is first
created. Changing them later has no effect on it.

### A real domain

Point `console.<domain>` and `auth.<domain>` at the server, allow port 443 in the firewall, and set:

```ini
IAM_DOMAIN=iam.example.com
HTTPS_PORT=443
BIND_ADDRESS=0.0.0.0
TLS_ISSUER=you@example.com
```

The gateway then requests certificates from Let's Encrypt. This path has not been tested, because it
needs a public server.

### Certificates

With `TLS_ISSUER=internal` the gateway creates its own authority. To stop browser warnings, export
the certificate and add it to the trusted authorities of your system or browser:

```sh
docker compose exec -T gateway cat /data/caddy/pki/authorities/local/root.crt > iam-root.crt
```

The directory has a separate authority. Its server certificate is renewed when the container starts
with less than 30 days left, so restart `openldap` at least once a year.

## Backup and restore

```sh
sh scripts/backup.sh                            # prints the folder it wrote
sh scripts/restore.sh backups/<time> --yes      # replaces all current data
```

A backup covers both databases and the directory, and can be made while the platform is in use. It
does not contain the `secrets` folder. A restore needs the secrets that were in use when the backup
was made, so keep an encrypted copy elsewhere. Backups contain password hashes: protect them too.

To move to a new machine, copy the repository, `.env`, `secrets` and the backup, then run the restore
script. It starts everything it needs.

## Connect an application

1. In the console, open **Applications** and register it. Choose *Web application* for one with a server,
   *Browser or mobile app* for one without, and *Service* for a program without a user.
2. Define its permissions, then add them to a role and grant the role to a group.
3. Configure the application with the discovery address
   `https://auth.<domain>:<port>/realms/iam/.well-known/openid-configuration`, the client ID and the
   secret.
4. In the application, check the token's signature, issuer and expiry, then read the permissions from
   `resource_access.<client id>.roles`. `apps/expenses` is a complete example.

An application that only speaks LDAP must join the `directory` network and trust the directory's
authority (volume `directory-ca`).

A service calls the admin API with a token from the client credentials grant and
`Authorization: Bearer`. It has no access until it is given roles.

## Upgrades

Change the image version in `compose.yaml` or the Dockerfile, make a backup, and run
`docker compose up -d --build --wait`. Keycloak and the API migrate their own databases. A new major
version of PostgreSQL needs a backup, an empty volume and a restore.

## Rotate secrets

- **OIDC client secrets and `session_key`**: replace the file in `secrets`, then run
  `docker compose up -d --force-recreate --wait`. A new `session_key` signs everyone out of the
  console.
- **Database, directory and `keycloak_bootstrap_secret`**: these are set on the first start.
  Change the value in the service first, then in the file, then recreate the containers.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| `up` fails at `provision` | `docker compose logs provision keycloak`. It is safe to run `up` again |
| The browser cannot find `console.iam.localhost` | Add `127.0.0.1 console.iam.localhost auth.iam.localhost expenses.iam.localhost mail.iam.localhost` to the hosts file |
| An authenticator code is refused | Each code works once, and the clocks must agree. Wait for the next code |
| Someone is locked out | Open the person in the console and unlock the account, or wait. The lock ends by itself |
| `platform-admin` cannot sign in and nobody else can help | Restore a backup, or use [Keycloak's recovery command](https://www.keycloak.org/server/bootstrap-admin-recovery) |
| The Directory page lists drift | Start a synchronisation. If it stays, compare the entry in LDAP with the person in the console |

Follow one request through the logs with its request ID, which is stored with each audit entry.

## Limits

The platform runs on one Docker host. High availability would need several Keycloak nodes with a
shared cache, replicated PostgreSQL and OpenLDAP, and an orchestrator. The API keeps its state in
PostgreSQL, so it can already run more than once.
