import { type Config, LDAP_GROUP_MAPPER, LDAP_PROVIDER, secret } from '../config.ts';
import type { KeycloakClient } from '../keycloak/client.ts';
import type { ComponentRep } from '../keycloak/types.ts';

const PROVIDER_TYPE = 'org.keycloak.storage.UserStorageProvider';
const MAPPER_TYPE = 'org.keycloak.storage.ldap.mappers.LDAPStorageMapper';

type FlatConfig = Record<string, string>;
const wrap = (config: FlatConfig) => Object.fromEntries(Object.entries(config).map(([k, v]) => [k, [v]]));

export async function findLdapProvider(kc: KeycloakClient): Promise<ComponentRep | undefined> {
  const components = await kc.get<ComponentRep[]>('/components', { type: PROVIDER_TYPE });
  return components.find((c) => c.name === LDAP_PROVIDER);
}

export async function setLdapEnabled(kc: KeycloakClient, provider: ComponentRep, enabled: boolean) {
  await kc.put(`/components/${provider.id}`, {
    ...provider,
    config: { ...provider.config, enabled: [String(enabled)] },
  });
}

export async function ensureLdap(kc: KeycloakClient, config: Config, realmId: string): Promise<string> {
  const base = config.ldap.baseDn;
  const settings = wrap({
    enabled: 'true',
    priority: '0',
    vendor: 'other',
    connectionUrl: config.ldap.url,
    useTruststoreSpi: 'always',
    connectionPooling: 'true',
    connectionTimeout: '5000',
    readTimeout: '10000',
    authType: 'simple',
    bindDn: `cn=keycloak,ou=services,${base}`,
    bindCredential: secret('ldap_keycloak_password'),
    usersDn: `ou=people,${base}`,
    searchScope: '1',
    usernameLDAPAttribute: 'uid',
    rdnLDAPAttribute: 'uid',
    uuidLDAPAttribute: 'entryUUID',
    userObjectClasses: 'inetOrgPerson',
    pagination: 'true',
    // Keycloak writes through to the directory, so both always describe the same people.
    editMode: 'WRITABLE',
    importEnabled: 'true',
    syncRegistrations: 'true',
    trustEmail: 'true',
    validatePasswordPolicy: 'true',
    usePasswordModifyExtendedOp: 'true',
    // Changes made directly in the directory show up within five minutes.
    changedSyncPeriod: '300',
    fullSyncPeriod: '86400',
    batchSizeForSync: '500',
    cachePolicy: 'MAX_LIFESPAN',
    maxLifespan: '300000',
  });

  const existing = await findLdapProvider(kc);
  const body = { name: LDAP_PROVIDER, providerId: 'ldap', providerType: PROVIDER_TYPE, parentId: realmId };
  let id: string;
  if (existing) {
    id = existing.id;
    await kc.put(`/components/${id}`, { ...existing, ...body, config: { ...existing.config, ...settings } });
  } else {
    id = await kc.create('/components', { ...body, config: settings });
  }

  const attribute = (
    keycloak: string,
    ldap: string,
    options: { mandatory?: boolean; readOnly?: boolean } = {},
  ) => ({
    providerId: 'user-attribute-ldap-mapper',
    config: {
      'user.model.attribute': keycloak,
      'ldap.attribute': ldap,
      'is.mandatory.in.ldap': String(options.mandatory ?? false),
      'read.only': String(options.readOnly ?? false),
      'always.read.value.from.ldap': 'true',
    },
  });
  // Keycloak adds default mappers. Reusing their names replaces them, notably "first name",
  // which by default points at cn and would lose the full name.
  const mappers: Record<string, { providerId: string; config: FlatConfig }> = {
    username: attribute('username', 'uid', { mandatory: true }),
    'first name': attribute('firstName', 'givenName'),
    'last name': attribute('lastName', 'sn', { mandatory: true }),
    email: attribute('email', 'mail'),
    'job title': attribute('jobTitle', 'title'),
    department: attribute('department', 'departmentNumber'),
    'employee id': attribute('employeeId', 'employeeNumber'),
    'full name': {
      providerId: 'full-name-ldap-mapper',
      config: { 'ldap.full.name.attribute': 'cn', 'read.only': 'false', 'write.only': 'true' },
    },
    [LDAP_GROUP_MAPPER]: {
      providerId: 'group-ldap-mapper',
      config: {
        'groups.dn': `ou=groups,${base}`,
        'groups.path': '/',
        'group.name.ldap.attribute': 'cn',
        'group.object.classes': 'groupOfNames',
        'preserve.group.inheritance': 'true',
        'ignore.missing.groups': 'true',
        'membership.ldap.attribute': 'member',
        'membership.attribute.type': 'DN',
        'membership.user.ldap.attribute': 'uid',
        // Membership is never copied: the directory answers every question about it.
        mode: 'LDAP_ONLY',
        'user.roles.retrieve.strategy': 'LOAD_GROUPS_BY_MEMBER_ATTRIBUTE',
        'mapped.group.attributes': 'description',
        // A group that vanishes from the directory may still carry role grants. It is reported
        // as drift for an administrator to decide on instead of being dropped silently.
        'drop.non.existing.groups.during.sync': 'false',
      },
    },
  };

  const current = await kc.get<ComponentRep[]>('/components', { parent: id, type: MAPPER_TYPE });
  for (const [name, mapper] of Object.entries(mappers)) {
    const match = current.find((c) => c.name === name);
    const representation = {
      name,
      providerId: mapper.providerId,
      providerType: MAPPER_TYPE,
      parentId: id,
      config: wrap(mapper.config),
    };
    if (match) await kc.put(`/components/${match.id}`, { ...representation, id: match.id });
    else await kc.create('/components', representation);
  }
  return id;
}
