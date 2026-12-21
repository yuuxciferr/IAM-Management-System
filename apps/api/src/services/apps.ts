import type { AppDetail, AppSummary, CreateAppInput, PermissionRef, UpdateAppInput } from '@iam/contracts';
import type { Actor } from '../auth/plugin.ts';
import type { Config } from '../config.ts';
import { conflict, forbidden, HttpError, notFound } from '../errors.ts';
import type { KeycloakClient } from '../keycloak/client.ts';
import type { ClientRep, RoleRep, UserRep } from '../keycloak/types.ts';
import type { AccessPolicy } from '../policy.ts';
import { isVisibleApp, toApp, toPermission } from './mapping.ts';

export class AppService {
  readonly #kc: KeycloakClient;
  readonly #config: Config;
  readonly #policy: AccessPolicy;

  constructor(kc: KeycloakClient, policy: AccessPolicy, config: Config) {
    this.#kc = kc;
    this.#policy = policy;
    this.#config = config;
  }

  async visible(): Promise<ClientRep[]> {
    return (await this.#kc.get<ClientRep[]>('/clients', { max: 1000 })).filter(isVisibleApp);
  }

  async list(): Promise<AppSummary[]> {
    return (await this.visible()).map(toApp).sort((a, b) => a.name.localeCompare(b.name));
  }

  async find(id: string): Promise<ClientRep> {
    const client = await this.#kc.get<ClientRep>(`/clients/${id}`);
    if (!isVisibleApp(client)) throw notFound('The application');
    return client;
  }

  async detail(id: string): Promise<AppDetail> {
    const client = await this.find(id);
    const [roles, account] = await Promise.all([
      this.#kc.get<RoleRep[]>(`/clients/${id}/roles`),
      client.serviceAccountsEnabled
        ? this.#kc.get<UserRep>(`/clients/${id}/service-account-user`)
        : Promise.resolve(undefined),
    ]);
    const { issuer } = this.#config.keycloak;
    return {
      ...toApp(client),
      redirectUris: client.redirectUris ?? [],
      permissions: roles.map((r) => toPermission(r, client.clientId)),
      serviceAccountUserId: account?.id ?? null,
      endpoints: { issuer, discovery: `${issuer}/.well-known/openid-configuration` },
    };
  }

  async create(input: CreateAppInput): Promise<{ id: string; secret: string | null }> {
    const interactive = input.type !== 'service';
    const id = await this.#kc.create('/clients', {
      clientId: input.clientId,
      name: input.name,
      description: input.description,
      protocol: 'openid-connect',
      enabled: true,
      publicClient: input.type === 'spa',
      standardFlowEnabled: interactive,
      serviceAccountsEnabled: input.type === 'service',
      // The implicit and password grants are ruled out by OAuth 2.1 and RFC 9700.
      implicitFlowEnabled: false,
      directAccessGrantsEnabled: false,
      // Tokens carry this application's own permissions only. With full scope, an application could
      // collect an administrator's console permissions from the token it receives at sign-in.
      fullScopeAllowed: false,
      redirectUris: input.redirectUris ?? [],
      webOrigins: input.type === 'spa' ? origins(input.redirectUris ?? []) : [],
      attributes: interactive
        ? { 'pkce.code.challenge.method': 'S256', 'post.logout.redirect.uris': '+' }
        : {},
    });
    return { id, secret: input.type === 'spa' ? null : await this.#readSecret(id) };
  }

  async update(actor: Actor, client: ClientRep, input: UpdateAppInput): Promise<void> {
    await this.#assertCanManage(actor, client);
    if (input.redirectUris?.length === 0 && client.standardFlowEnabled) {
      throw new HttpError(400, 'invalid', 'Add at least one redirect URI', { redirectUris: 'Required' });
    }
    await this.#kc.put(`/clients/${client.id}`, {
      ...client,
      ...input,
      ...(input.redirectUris && client.publicClient ? { webOrigins: origins(input.redirectUris) } : {}),
    });
  }

  async rotateSecret(actor: Actor, client: ClientRep): Promise<string> {
    await this.#assertCanManage(actor, client);
    if (client.publicClient) throw conflict('Public applications have no secret');
    await this.#kc.post(`/clients/${client.id}/client-secret`);
    return this.#readSecret(client.id);
  }

  async remove(actor: Actor, client: ClientRep): Promise<void> {
    await this.#assertCanManage(actor, client);
    await this.#kc.delete(`/clients/${client.id}`);
  }

  async addPermission(client: ClientRep, input: { name: string; description: string }): Promise<void> {
    assertEditable(client);
    await this.#kc.post(`/clients/${client.id}/roles`, input);
  }

  async removePermission(client: ClientRep, permissionId: string): Promise<string> {
    assertEditable(client);
    const role = (await this.#kc.get<RoleRep[]>(`/clients/${client.id}/roles`)).find(
      (r) => r.id === permissionId,
    );
    if (!role) throw notFound('The permission');
    await this.#kc.delete(`/roles-by-id/${role.id}`);
    return role.name;
  }

  /** Every permission of every visible application, by id. */
  async permissionRoles(): Promise<Map<string, { role: RoleRep; app: string }>> {
    const apps = await this.visible();
    const perApp = await Promise.all(
      apps.map(async ({ id, clientId }) =>
        (await this.#kc.get<RoleRep[]>(`/clients/${id}/roles`)).map((role) => ({ role, app: clientId })),
      ),
    );
    return new Map(perApp.flat().map((entry) => [entry.role.id, entry]));
  }

  async permissions(): Promise<PermissionRef[]> {
    return [...(await this.permissionRoles()).values()]
      .map(({ role, app }) => toPermission(role, app))
      .sort((a, b) => a.app.localeCompare(b.app) || a.name.localeCompare(b.name));
  }

  /** Whoever controls a service's secret can act as that service, so its access counts as theirs. */
  async #assertCanManage(actor: Actor, client: ClientRep): Promise<void> {
    assertEditable(client);
    if (!client.serviceAccountsEnabled) return;
    const account = await this.#kc.get<UserRep>(`/clients/${client.id}/service-account-user`);
    await this.#policy.assertCanManageUser(actor, account.id);
  }

  async #readSecret(id: string): Promise<string> {
    return (await this.#kc.get<{ value: string }>(`/clients/${id}/client-secret`)).value;
  }
}

const origins = (uris: string[]) => [...new Set(uris.map((u) => new URL(u).origin))];

function assertEditable(client: ClientRep): void {
  if (client.attributes?.['iam.builtIn'] === 'true')
    throw forbidden('This application is part of the platform');
}
