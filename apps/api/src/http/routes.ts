import {
  activityQuery,
  auditQuery,
  createAppInput,
  createGroupInput,
  createPermissionInput,
  createRoleInput,
  createUserInput,
  type Me,
  permissionRefs,
  updateAppInput,
  updateGroupInput,
  updateRoleInput,
  updateUserInput,
  userQuery,
} from '@iam/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { type AuditLog, listActivity } from '../audit.ts';
import { requirePermission } from '../auth/plugin.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import { HttpError } from '../errors.ts';
import type { DashboardService } from '../services/activity.ts';
import type { AppService } from '../services/apps.ts';
import type { DirectoryService } from '../services/directory.ts';
import type { GroupService } from '../services/groups.ts';
import type { RoleService } from '../services/roles.ts';
import type { UserService } from '../services/users.ts';

export interface Services {
  config: Config;
  db: Db;
  audit: AuditLog;
  users: UserService;
  groups: GroupService;
  roles: RoleService;
  apps: AppService;
  directory: DirectoryService;
  dashboard: DashboardService;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Prevents a refusal from being written to the audit trail twice. */
    audited: boolean;
  }
}

interface Target {
  type: string;
  id?: string | null;
  name?: string | null;
}

const uuid = z.uuid();

/** Path parameters go into Keycloak URLs, so they are validated, never just forwarded. */
function id(request: FastifyRequest, name = 'id'): string {
  const parsed = uuid.safeParse((request.params as Record<string, string>)[name]);
  if (!parsed.success) throw new HttpError(404, 'not_found', 'The requested item was not found');
  return parsed.data;
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const fields = Object.fromEntries(result.error.issues.map((i) => [i.path.join('.'), i.message]));
  throw new HttpError(400, 'invalid', 'Check the highlighted fields', fields);
}

export function registerRoutes(app: FastifyInstance, services: Services) {
  const { audit, users, groups, roles, apps, directory, config } = services;
  const can = (...permissions: Parameters<typeof requirePermission>) => ({
    preHandler: requirePermission(...permissions),
  });

  app.decorateRequest('audited', false);

  /** Runs a change and records it with its outcome, whatever that is. */
  async function audited<T>(
    request: FastifyRequest,
    action: string,
    target: Target,
    work: () => Promise<T>,
    detail: (result?: T) => Record<string, unknown> = () => ({}),
  ): Promise<T> {
    const record = (outcome: 'success' | 'failure' | 'denied', extra: Record<string, unknown>) => {
      request.audited = true;
      return audit.record({
        actorId: request.actor.id,
        actorName: request.actor.username,
        action,
        targetType: target.type,
        targetId: target.id,
        targetName: target.name,
        outcome,
        detail: extra,
        ip: request.ip,
        requestId: request.id,
      });
    };
    let result: T;
    try {
      result = await work();
    } catch (error) {
      const denied = error instanceof HttpError && error.status === 403;
      const reason = error instanceof Error ? error.message : 'Unknown error';
      await record(denied ? 'denied' : 'failure', { ...detail(), reason });
      throw error;
    }
    await record('success', detail(result));
    return result;
  }

  // Everyone who is signed in

  app.get('/me', async (request): Promise<Me> => {
    const { permissions, ...actor } = request.actor;
    return {
      ...actor,
      permissions: [...permissions],
      organization: config.organization,
      accountUrl: `${config.keycloak.issuer}/account`,
    };
  });

  app.get('/dashboard', can('users:read'), (request) =>
    services.dashboard.load(request.actor.permissions.has('audit:read')),
  );

  // People

  app.get('/users', can('users:read'), (request) => users.list(parse(userQuery, request.query)));
  app.get('/users/:id', can('users:read'), (request) => users.detail(request.actor, id(request)));

  app.post('/users', can('users:create'), async (request, reply) => {
    const input = parse(createUserInput, request.body);
    const target: Target = { type: 'user', name: input.username };
    const result = await audited(
      request,
      'user.create',
      target,
      async () => {
        const created = await users.create(request.actor, input);
        target.id = created.id;
        return created;
      },
      () => ({ department: input.department, groups: input.groupIds.length }),
    );
    return reply.code(201).send(result);
  });

  app.patch('/users/:id', can('users:update'), async (request, reply) => {
    const input = parse(updateUserInput, request.body);
    const user = await users.find(id(request));
    const stateOnly = Object.keys(input).join() === 'enabled';
    const action = stateOnly ? (input.enabled ? 'user.enable' : 'user.disable') : 'user.update';
    await audited(
      request,
      action,
      { type: 'user', id: user.id, name: user.username },
      () => users.update(request.actor, user, input),
      () => ({ fields: Object.keys(input) }),
    );
    return reply.code(204).send();
  });

  app.delete('/users/:id', can('users:delete'), async (request, reply) => {
    const user = await users.find(id(request));
    await audited(request, 'user.delete', { type: 'user', id: user.id, name: user.username }, () =>
      users.remove(request.actor, user),
    );
    return reply.code(204).send();
  });

  app.post('/users/:id/password-reset', can('users:credentials'), async (request) => {
    const { method } = parse(z.object({ method: z.enum(['temporary', 'email']) }), request.body);
    const user = await users.find(id(request));
    return audited(
      request,
      'user.password-reset',
      { type: 'user', id: user.id, name: user.username },
      () => users.resetPassword(request.actor, user.id, method),
      () => ({ method }),
    );
  });

  const userAction = (
    method: 'POST' | 'DELETE',
    path: string,
    permission: Parameters<typeof requirePermission>[0],
    action: string,
    run: (request: FastifyRequest, userId: string) => Promise<void>,
  ) =>
    app.route({
      method,
      url: `/users/:id/${path}`,
      ...can(permission),
      handler: async (request, reply) => {
        const user = await users.find(id(request));
        await audited(request, action, { type: 'user', id: user.id, name: user.username }, () =>
          run(request, user.id),
        );
        return reply.code(204).send();
      },
    });
  userAction('DELETE', 'mfa', 'users:credentials', 'user.mfa-reset', (r, u) => users.removeMfa(r.actor, u));
  userAction('DELETE', 'lockout', 'users:credentials', 'user.unlock', (r, u) => users.unlock(r.actor, u));
  userAction('DELETE', 'sessions', 'sessions:revoke', 'user.sign-out', (r, u) => users.signOut(r.actor, u));

  for (const granted of [true, false]) {
    const method = granted ? 'PUT' : 'DELETE';

    app.route({
      method,
      url: '/users/:id/roles/:roleId',
      ...can('roles:assign'),
      handler: async (request, reply) => {
        const [user, role] = await Promise.all([users.find(id(request)), roles.find(id(request, 'roleId'))]);
        await audited(
          request,
          granted ? 'user.role-grant' : 'user.role-revoke',
          { type: 'user', id: user.id, name: user.username },
          () => users.setRole(request.actor, user, role, granted),
          () => ({ role: role.name }),
        );
        return reply.code(204).send();
      },
    });

    app.route({
      method,
      url: '/users/:id/groups/:groupId',
      ...can('groups:members'),
      handler: async (request, reply) => {
        const [user, group] = await Promise.all([
          users.find(id(request)),
          groups.find(id(request, 'groupId')),
        ]);
        await audited(
          request,
          granted ? 'group.member-add' : 'group.member-remove',
          { type: 'user', id: user.id, name: user.username },
          () => users.setGroup(request.actor, user.id, group.id, granted),
          () => ({ group: group.path }),
        );
        return reply.code(204).send();
      },
    });

    app.route({
      method,
      url: '/groups/:id/roles/:roleId',
      ...can('roles:assign'),
      handler: async (request, reply) => {
        const [group, role] = await Promise.all([
          groups.find(id(request)),
          roles.find(id(request, 'roleId')),
        ]);
        await audited(
          request,
          granted ? 'group.role-grant' : 'group.role-revoke',
          { type: 'group', id: group.id, name: group.path },
          () => groups.setRole(request.actor, group, role, granted),
          () => ({ role: role.name }),
        );
        return reply.code(204).send();
      },
    });
  }

  // Groups

  app.get('/groups', can('groups:read'), () => groups.tree());
  app.get('/groups/:id', can('groups:read'), (request) => groups.detail(id(request)));

  app.post('/groups', can('groups:manage'), async (request, reply) => {
    const input = parse(createGroupInput, request.body);
    const target: Target = { type: 'group', name: input.name };
    const result = await audited(request, 'group.create', target, async () => {
      const created = await groups.create(input);
      target.id = created.id;
      return created;
    });
    return reply.code(201).send(result);
  });

  app.patch('/groups/:id', can('groups:manage'), async (request, reply) => {
    const input = parse(updateGroupInput, request.body);
    const group = await groups.find(id(request));
    await audited(request, 'group.update', { type: 'group', id: group.id, name: group.path }, () =>
      groups.describe(group, input.description),
    );
    return reply.code(204).send();
  });

  app.delete('/groups/:id', can('groups:manage'), async (request, reply) => {
    const group = await groups.find(id(request));
    await audited(request, 'group.delete', { type: 'group', id: group.id, name: group.path }, () =>
      groups.remove(request.actor, group),
    );
    return reply.code(204).send();
  });

  // Roles and permissions

  app.get('/roles', can('roles:read'), () => roles.list());
  app.get('/roles/:id', can('roles:read'), (request) => roles.detail(id(request)));
  app.get('/permissions', can('roles:read'), () => apps.permissions());

  app.post('/roles', can('roles:manage'), async (request, reply) => {
    const input = parse(createRoleInput, request.body);
    const target: Target = { type: 'role', name: input.name };
    const result = await audited(request, 'role.create', target, async () => {
      const created = await roles.create(input);
      target.id = created.id;
      return created;
    });
    return reply.code(201).send(result);
  });

  app.patch('/roles/:id', can('roles:manage'), async (request, reply) => {
    const input = parse(updateRoleInput, request.body);
    const role = await roles.find(id(request));
    await audited(request, 'role.update', { type: 'role', id: role.id, name: role.name }, () =>
      roles.describe(role, input.description),
    );
    return reply.code(204).send();
  });

  app.put('/roles/:id/permissions', can('roles:manage'), async (request, reply) => {
    const input = parse(permissionRefs, request.body);
    const role = await roles.find(id(request));
    await audited(
      request,
      'role.permissions',
      { type: 'role', id: role.id, name: role.name },
      () => roles.setPermissions(request.actor, role, input.permissionIds),
      (difference) => difference ?? {},
    );
    return reply.code(204).send();
  });

  app.delete('/roles/:id', can('roles:manage'), async (request, reply) => {
    const role = await roles.find(id(request));
    await audited(request, 'role.delete', { type: 'role', id: role.id, name: role.name }, () =>
      roles.remove(request.actor, role),
    );
    return reply.code(204).send();
  });

  // Applications

  app.get('/apps', can('apps:read'), () => apps.list());
  app.get('/apps/:id', can('apps:read'), (request) => apps.detail(id(request)));

  app.post('/apps', can('apps:manage'), async (request, reply) => {
    const input = parse(createAppInput, request.body);
    const target: Target = { type: 'app', name: input.clientId };
    const result = await audited(
      request,
      'app.create',
      target,
      async () => {
        const created = await apps.create(input);
        target.id = created.id;
        return created;
      },
      () => ({ type: input.type, redirectUris: input.redirectUris }),
    );
    return reply.code(201).send(result);
  });

  app.patch('/apps/:id', can('apps:manage'), async (request, reply) => {
    const input = parse(updateAppInput, request.body);
    const client = await apps.find(id(request));
    await audited(
      request,
      'app.update',
      { type: 'app', id: client.id, name: client.clientId },
      () => apps.update(request.actor, client, input),
      () => ({ ...input }),
    );
    return reply.code(204).send();
  });

  app.delete('/apps/:id', can('apps:manage'), async (request, reply) => {
    const client = await apps.find(id(request));
    await audited(request, 'app.delete', { type: 'app', id: client.id, name: client.clientId }, () =>
      apps.remove(request.actor, client),
    );
    return reply.code(204).send();
  });

  app.post('/apps/:id/secret', can('apps:manage'), async (request) => {
    const client = await apps.find(id(request));
    const secret = await audited(
      request,
      'app.rotate-secret',
      { type: 'app', id: client.id, name: client.clientId },
      () => apps.rotateSecret(request.actor, client),
    );
    return { secret };
  });

  app.post('/apps/:id/permissions', can('apps:manage'), async (request, reply) => {
    const input = parse(createPermissionInput, request.body);
    const client = await apps.find(id(request));
    await audited(
      request,
      'app.permission-add',
      { type: 'app', id: client.id, name: client.clientId },
      () => apps.addPermission(client, input),
      () => ({ permission: input.name }),
    );
    return reply.code(204).send();
  });

  app.delete('/apps/:id/permissions/:permissionId', can('apps:manage'), async (request, reply) => {
    const client = await apps.find(id(request));
    await audited(
      request,
      'app.permission-remove',
      { type: 'app', id: client.id, name: client.clientId },
      () => apps.removePermission(client, id(request, 'permissionId')),
      (permission) => ({ permission }),
    );
    return reply.code(204).send();
  });

  // Directory

  app.get('/directory', can('directory:read'), () => directory.status());
  app.post('/directory/sync', can('directory:sync'), (request) =>
    audited(
      request,
      'directory.sync',
      { type: 'directory', name: config.ldap.baseDn },
      () => directory.sync(),
      (result) => ({ ...result }),
    ),
  );

  // Monitoring

  app.get('/audit', can('audit:read'), (request) => audit.list(parse(auditQuery, request.query)));
  app.get('/audit/verify', can('audit:read'), () => audit.verify());
  app.get('/activity', can('audit:read'), (request) =>
    listActivity(services.db, parse(activityQuery, request.query)),
  );
}
