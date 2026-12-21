# Security

## Trust boundaries

Only the gateway publishes a port, on `127.0.0.1` unless configured otherwise.

- On the `auth` host it forwards the `iam` realm and static files. Keycloak's admin console, Admin
  API, `master` realm, health and metrics return 404 from outside.
- The API is the only service that holds administrative access to Keycloak, and it authorizes every
  request itself. The console hides what a person cannot do, but that is only a convenience.
- The directory accepts TLS connections only, refuses anonymous reads, and gives each service its own
  account. The console's account can edit groups and lock accounts. It cannot edit people or set
  passwords.
- Traffic between the gateway, the API and Keycloak is plain HTTP on a private Docker network of one
  host. If you spread the services over several hosts, encrypt it.

## Controls

| Threat | Control |
| --- | --- |
| Stolen passwords | Second factor required for the console and for approving expenses, lockout after repeated failures, 12-character minimum |
| Script injection in the console | Strict content security policy, no tokens in the browser, `HttpOnly` cookies |
| Cross-site requests | `SameSite` and `__Host-` cookies, and the `Origin` header must match on every change |
| Stolen authorization code | PKCE, pushed authorization requests, exact redirect addresses |
| Stolen refresh token | Each works once. Reuse ends the session |
| Stolen database copy | Tokens are encrypted with a key kept outside the database, session ids are hashed, directory passwords use Argon2 |
| Administrator raising their own access | [Delegation rules](architecture.md#delegation-rules), covered by unit and browser tests |
| Hidden or altered audit entries | The API's database login can only insert and read. A hash chain exposes edits made with higher privileges |
| Compromised container | No capabilities, no privilege escalation, read-only file systems, memory limits, separate networks. PostgreSQL keeps the few capabilities it needs to start, and Keycloak needs a writable file system |
| Leaked secrets | Generated per installation, mounted as files, ignored by Git. The one exception is `SMTP_PASSWORD`, which is an environment variable |

## Known limits

- **The API's Keycloak account is powerful.** It needs `manage-realm` and `manage-clients` to manage
  roles and applications. Someone who takes over the API process controls the realm.
- **`users:update` reaches beyond the console.** The delegation rules compare console permissions
  only. Someone who can manage accounts can also manage a person with high privileges in another
  application, if that person has none in the console.
- **Cutting off the end of the audit trail** with database superuser rights is not visible inside the
  database, because the remaining chain is still valid. Send the API's output to a separate log
  system to detect it.
- **An audit entry is written after the change.** If the database fails between the two, the caller
  gets an error although the change happened. The entry is still in the API's output.
- **Client addresses** can appear as the Docker gateway's address when requests come from the same
  machine.
- **The demo profile is for demonstration.** Its mail inbox has no sign-in, so anyone who can reach
  the port can read password reset links. All demo accounts share one password.
- **Secret files are readable inside the `secrets` folder**, because containers run as different
  users. The folder itself is restricted to its owner.

## Before real use

1. Set `COMPOSE_PROFILES=` and `DEMO_DATA=false` before the first start.
2. Use a real domain and certificate, as described in [Operations](operations.md#a-real-domain).
3. Sign in as `platform-admin`, enrol a second factor, give named people the roles they need, and
   keep `platform-admin` for emergencies.
4. Schedule backups, store a copy of `secrets` elsewhere, and rehearse a restore.
5. Collect the container output in a separate log system.
