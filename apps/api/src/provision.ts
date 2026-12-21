/**
 * Brings the Keycloak realm to its declared state. Runs on every start and is idempotent:
 * settings owned by this file are reapplied, anything administrators created is left alone.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { CONSOLE_API_CLIENT } from '@iam/contracts';
import { CLIENTS, type Config, LDAP_GROUP_MAPPER, loadConfig, MFA_ACR, secret } from './config.ts';
import { HttpError } from './errors.ts';
import { KeycloakClient } from './keycloak/client.ts';
import type { ComponentRep, RoleRep, SyncRep, UserRep } from './keycloak/types.ts';
import {
  allGroups,
  clientByName,
  ensureClient,
  ensureConsoleAccess,
  ensurePermissions,
  ensureRole,
} from './provision/access.ts';
import { BROWSER_FLOW, ensureBrowserFlow } from './provision/flow.ts';
import { ensureLdap, findLdapProvider, setLdapEnabled } from './provision/ldap.ts';

const DEMO_MARKER = 'iam.demoSeeded';
const PROVISIONER = 'bootstrap-provisioner';
const PLATFORM_ADMIN = 'platform-admin';

const log = (message: string) =>
  console.log(JSON.stringify({ level: 'info', component: 'provision', message }));

interface RealmRep extends Record<string, unknown> {
  id: string;
  attributes: Record<string, string>;
}

function realmSettings(config: Config) {
  const smtpUser = process.env.SMTP_USER;
  return {
    enabled: true,
    displayName: config.organization,
    loginTheme: 'iam',
    internationalizationEnabled: true,
    supportedLocales: ['en', 'fr', 'ar'],
    defaultLocale: 'en',
    sslRequired: 'external',

    registrationAllowed: false,
    resetPasswordAllowed: true,
    rememberMe: false,
    loginWithEmailAllowed: true,
    duplicateEmailsAllowed: false,
    editUsernameAllowed: false,

    // Length and context over composition rules, following NIST SP 800-63B.
    passwordPolicy: 'length(12) and maxLength(128) and notUsername(undefined) and notEmail(undefined)',
    bruteForceProtected: true,
    permanentLockout: false,
    failureFactor: 5,
    waitIncrementSeconds: 60,
    maxFailureWaitSeconds: 900,
    maxDeltaTimeSeconds: 43_200,

    accessTokenLifespan: 300,
    ssoSessionIdleTimeout: 1800,
    ssoSessionMaxLifespan: 36_000,
    // A refresh token works once. Replaying a stolen one ends the session.
    revokeRefreshToken: true,
    refreshTokenMaxReuse: 0,

    eventsEnabled: true,
    eventsExpiration: 90 * 86_400,
    adminEventsEnabled: true,
    adminEventsDetailsEnabled: false,

    smtpServer: process.env.SMTP_HOST
      ? {
          host: process.env.SMTP_HOST,
          port: process.env.SMTP_PORT,
          from: process.env.SMTP_FROM,
          fromDisplayName: config.organization,
          starttls: process.env.SMTP_STARTTLS,
          auth: String(Boolean(smtpUser)),
          ...(smtpUser ? { user: smtpUser, password: process.env.SMTP_PASSWORD } : {}),
        }
      : {},
  };
}

async function ensureRealm(kc: KeycloakClient, config: Config): Promise<RealmRep> {
  const settings = realmSettings(config);
  const loa = { 'acr.loa.map': JSON.stringify({ pwd: 1, [MFA_ACR]: 2 }) };
  const existing = await kc.find<RealmRep>('');
  if (!existing) {
    log('creating the realm');
    await kc.request('POST', '@', { realm: config.keycloak.realm, ...settings, attributes: loa });
  } else {
    await kc.put('', { ...settings, attributes: { ...existing.attributes, ...loa } });
  }
  return kc.get<RealmRep>('');
}

/** Names, email and employment data are managed centrally: people see them, administrators edit them. */
async function ensureUserProfile(kc: KeycloakClient) {
  const profile = await kc.get<{ attributes: Record<string, unknown>[]; unmanagedAttributePolicy?: string }>(
    '/users/profile',
  );
  const permissions = { view: ['admin', 'user'], edit: ['admin'] };
  const custom = [
    ['jobTitle', 'Job title', 100],
    ['department', 'Department', 100],
    ['employeeId', 'Employee ID', 50],
  ].map(([name, displayName, max]) => ({
    name,
    displayName,
    permissions,
    validations: { length: { max }, 'person-name-prohibited-characters': {} },
    multivalued: false,
  }));
  const names = new Set(custom.map((a) => a.name));
  await kc.put('/users/profile', {
    ...profile,
    attributes: [
      ...profile.attributes.filter((a) => !names.has(a.name as string)).map((a) => ({ ...a, permissions })),
      ...custom,
    ],
    unmanagedAttributePolicy: 'ADMIN_VIEW',
  });
}

async function ensureClients(kc: KeycloakClient, config: Config) {
  const { apiUuid, permissions } = await ensureConsoleAccess(kc);

  const consoleUuid = await ensureClient(kc, {
    clientId: CLIENTS.console,
    name: 'IAM Console',
    description: 'Administration console',
    baseUrl: `${config.consoleOrigin}/`,
    secret: secret('oidc_console_secret'),
    publicClient: false,
    standardFlowEnabled: true,
    directAccessGrantsEnabled: false,
    serviceAccountsEnabled: false,
    // The console token carries console permissions and nothing else.
    fullScopeAllowed: false,
    redirectUris: [`${config.consoleOrigin}/auth/callback`],
    webOrigins: [],
    attributes: {
      'iam.builtIn': 'true',
      'pkce.code.challenge.method': 'S256',
      'require.pushed.authorization.requests': 'true',
      'post.logout.redirect.uris': `${config.consoleOrigin}/`,
      'backchannel.logout.url': 'http://api:3000/auth/backchannel-logout',
      'backchannel.logout.session.required': 'true',
      'default.acr.values': config.requireMfa ? MFA_ACR : '',
    },
    protocolMappers: undefined,
  });
  await kc.post(`/clients/${consoleUuid}/scope-mappings/clients/${apiUuid}`, permissions);
  const mappers = await kc.get<{ name: string }[]>(`/clients/${consoleUuid}/protocol-mappers/models`);
  if (!mappers.some((m) => m.name === 'console api audience')) {
    await kc.post(`/clients/${consoleUuid}/protocol-mappers/models`, {
      name: 'console api audience',
      protocol: 'openid-connect',
      protocolMapper: 'oidc-audience-mapper',
      config: { 'included.client.audience': CONSOLE_API_CLIENT, 'access.token.claim': 'true' },
    });
  }

  const serviceUuid = await ensureClient(kc, {
    clientId: CLIENTS.service,
    name: 'IAM service account',
    description: 'Used by the administration API to call Keycloak',
    secret: secret('oidc_service_secret'),
    publicClient: false,
    standardFlowEnabled: false,
    directAccessGrantsEnabled: false,
    serviceAccountsEnabled: true,
    fullScopeAllowed: false,
    attributes: { 'iam.builtIn': 'true' },
  });
  // Since 26.x the Admin REST API only accepts tokens that were issued for it explicitly.
  const scopes = await kc.get<{ id: string; name: string }[]>('/client-scopes');
  const adminScope = scopes.find((s) => s.name === 'kc-admin-api');
  if (!adminScope) throw new Error('The kc-admin-api client scope is missing');
  await kc.put(`/clients/${serviceUuid}/default-client-scopes/${adminScope.id}`);
  const management = await clientByName(kc, 'realm-management');
  const account = await kc.get<UserRep>(`/clients/${serviceUuid}/service-account-user`);
  const needed = new Set([
    'manage-users',
    'view-users',
    'manage-realm',
    'view-realm',
    'manage-clients',
    'view-events',
  ]);
  const roles = (await kc.get<RoleRep[]>(`/clients/${management?.id}/roles`)).filter((r) =>
    needed.has(r.name),
  );
  await kc.post(`/clients/${serviceUuid}/scope-mappings/clients/${management?.id}`, roles);
  await kc.post(`/users/${account.id}/role-mappings/clients/${management?.id}`, roles);
}

/**
 * Break-glass account. It must be local to Keycloak so that it still works when the directory is
 * down. New accounts normally go to the directory, hence the provider is off while it is created.
 */
async function ensurePlatformAdmin(kc: KeycloakClient) {
  const [existing] = await kc.get<UserRep[]>('/users', { username: PLATFORM_ADMIN, exact: true });
  if (existing) return;
  const provider = await findLdapProvider(kc);
  if (provider) await setLdapEnabled(kc, provider, false);
  const id = await kc.create('/users', {
    username: PLATFORM_ADMIN,
    firstName: 'Platform',
    lastName: 'Administrator',
    email: process.env.PLATFORM_ADMIN_EMAIL,
    emailVerified: true,
    enabled: true,
    credentials: [{ type: 'password', value: secret('platform_admin_password'), temporary: true }],
  });
  await kc.post(`/users/${id}/role-mappings/realm`, [await kc.get<RoleRep>('/roles/iam-super-admin')]);
  log(`created the break-glass administrator ${PLATFORM_ADMIN}`);
}

async function syncDirectory(kc: KeycloakClient, providerId: string) {
  const users = await kc.post<SyncRep>(`/user-storage/${providerId}/sync`, undefined, {
    action: 'triggerFullSync',
  });
  const mappers = await kc.get<ComponentRep[]>('/components', { parent: providerId });
  const groups = mappers.find((m) => m.name === LDAP_GROUP_MAPPER);
  await kc.post(`/user-storage/${providerId}/mappers/${groups?.id}/sync`, undefined, {
    direction: 'fedToKeycloak',
  });
  log(`directory synchronised, ${users.added} people added and ${users.updated} updated`);
}

/** Runs once per installation, so later changes by administrators are never reverted. */
async function seedDemo(kc: KeycloakClient, config: Config, realm: RealmRep) {
  const uuid = await ensureClient(kc, {
    clientId: CLIENTS.expenses,
    name: 'Expenses',
    description: 'Sample application that relies on single sign-on',
    baseUrl: `${config.expensesOrigin}/`,
    secret: secret('oidc_expenses_secret'),
    publicClient: false,
    standardFlowEnabled: true,
    directAccessGrantsEnabled: false,
    fullScopeAllowed: false,
    redirectUris: [`${config.expensesOrigin}/callback`],
    attributes: {
      'pkce.code.challenge.method': 'S256',
      'post.logout.redirect.uris': `${config.expensesOrigin}/`,
      'backchannel.logout.url': 'http://expenses:3000/backchannel-logout',
      'backchannel.logout.session.required': 'true',
    },
  });
  if (realm.attributes[DEMO_MARKER]) return;

  const permissions = await ensurePermissions(kc, uuid, {
    'expenses:submit': 'Submit expense claims',
    'expenses:approve': 'Approve expense claims of others',
  });
  const pick = (...names: string[]) =>
    names.map((n) => permissions.get(n)).filter((r): r is RoleRep => Boolean(r));
  await ensureRole(kc, 'employee', 'Applications every employee needs', pick('expenses:submit'));
  await ensureRole(kc, 'expense-approver', 'Approves expense claims', pick('expenses:approve'));

  const grants: Record<string, string[]> = {
    '/executive': ['employee'],
    '/it': ['employee'],
    '/it/service-desk': ['iam-helpdesk'],
    '/it/iam-operators': ['iam-user-admin', 'iam-access-admin'],
    '/risk': ['employee', 'iam-auditor'],
    '/human-resources': ['employee'],
    '/finance': ['employee'],
    '/finance/finance-approvers': ['expense-approver'],
    '/engineering': ['employee'],
  };
  const groups = new Map((await allGroups(kc)).map((g) => [g.path, g]));
  for (const [path, names] of Object.entries(grants)) {
    const group = groups.get(path);
    if (!group) throw new Error(`Demo group ${path} is missing. Was DEMO_DATA enabled on the first start?`);
    const roles = await Promise.all(names.map((n) => kc.get<RoleRep>(`/roles/${n}`)));
    await kc.post(`/groups/${group.id}/role-mappings/realm`, roles);
  }
  const current = await kc.get<RealmRep>('');
  await kc.put('', { attributes: { ...current.attributes, [DEMO_MARKER]: 'true' } });
  log('demo roles and application created');
}

/** Lets the activity feed tell this job's changes apart from manual ones. */
async function recordProvisioner(kc: KeycloakClient) {
  const [self] = await kc.get<{ id: string }[]>('@/master/clients', { clientId: PROVISIONER });
  const { attributes } = await kc.get<RealmRep>('');
  await kc.put('', { attributes: { ...attributes, 'iam.provisionerClient': self?.id ?? '' } });
}

async function main() {
  const config = loadConfig();
  const kc = new KeycloakClient({
    baseUrl: config.keycloak.internalUrl,
    tokenRealm: 'master',
    realm: config.keycloak.realm,
    clientId: PROVISIONER,
    clientSecret: secret('keycloak_bootstrap_secret'),
  });

  const realm = await ensureRealm(kc, config);
  await recordProvisioner(kc);
  await ensureUserProfile(kc);
  await ensureBrowserFlow(kc);
  await kc.put('', { browserFlow: BROWSER_FLOW });
  await ensureClients(kc, config);
  await ensurePlatformAdmin(kc);
  await syncDirectory(kc, await ensureLdap(kc, config, realm.id));
  if (process.env.DEMO_DATA === 'true') await seedDemo(kc, config, realm);
  log('realm is up to date');
}

/** Keycloak can report ready a moment before it accepts admin calls, so transient failures are retried. */
for (let attempt = 1; ; attempt++) {
  try {
    await main();
    break;
  } catch (error) {
    const transient = error instanceof HttpError && error.status === 502;
    if (!transient || attempt === 5) {
      console.error(error);
      process.exit(1);
    }
    log(`attempt ${attempt} failed, retrying: ${error.message}`);
    await sleep(attempt * 2000);
  }
}
