import { readFileSync } from 'node:fs';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

/** Secrets are mounted as files so they never show up in the environment or in `docker inspect`. */
export function secret(name: string): string {
  return readFileSync(`${process.env.SECRETS_DIR ?? '/run/secrets'}/${name}`, 'utf8').trim();
}

export function loadConfig() {
  const domain = required('IAM_DOMAIN');
  const port = process.env.HTTPS_PORT ?? '443';
  const origin = (host: string) => `https://${host}.${domain}${port === '443' ? '' : `:${port}`}`;
  const realm = process.env.KEYCLOAK_REALM ?? 'iam';
  const internal = required('KEYCLOAK_INTERNAL_URL');
  return {
    organization: process.env.ORGANIZATION ?? 'Example Corp',
    requireMfa: process.env.CONSOLE_REQUIRE_MFA !== 'false',
    consoleOrigin: origin('console'),
    authOrigin: origin('auth'),
    expensesOrigin: origin('expenses'),
    keycloak: {
      realm,
      internalUrl: internal,
      /** What browsers and tokens see. */
      issuer: `${origin('auth')}/realms/${realm}`,
      /** The same realm, reached without leaving the container network. */
      internalIssuer: `${internal}/realms/${realm}`,
    },
    ldap: {
      url: required('LDAP_URL'),
      baseDn: required('LDAP_BASE_DN'),
      caFile: required('LDAP_CA_FILE'),
    },
    database: {
      host: required('DATABASE_HOST'),
      port: Number(process.env.DATABASE_PORT ?? 5432),
      database: 'iam',
    },
  };
}

export type Config = ReturnType<typeof loadConfig>;

/** Client ids shared by provisioning and the runtime. */
export const CLIENTS = {
  console: 'iam-console',
  service: 'iam-service',
  expenses: 'expenses',
} as const;

export const LDAP_PROVIDER = 'openldap';
export const LDAP_GROUP_MAPPER = 'groups';
export const MFA_ACR = 'mfa';
