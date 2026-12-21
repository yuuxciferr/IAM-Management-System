import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import rateLimit from '@fastify/rate-limit';
import type { ApiError } from '@iam/contracts';
import fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { AuditLog } from './audit.ts';
import { Oidc } from './auth/oidc.ts';
import { registerAuth } from './auth/plugin.ts';
import { SessionStore } from './auth/sessions.ts';
import { CLIENTS, type Config, secret } from './config.ts';
import { connect } from './db.ts';
import { Directory } from './directory.ts';
import { HttpError } from './errors.ts';
import { registerRoutes } from './http/routes.ts';
import { KeycloakClient } from './keycloak/client.ts';
import { AccessPolicy } from './policy.ts';
import { ActivityCollector, DashboardService } from './services/activity.ts';
import { AppService } from './services/apps.ts';
import { DirectoryService } from './services/directory.ts';
import { GroupService } from './services/groups.ts';
import { RoleService } from './services/roles.ts';
import { UserService } from './services/users.ts';

const HOUR = 3_600_000;

export async function buildApp(config: Config): Promise<FastifyInstance> {
  const app = fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? 'info',
      redact: ['req.headers.authorization', 'req.headers.cookie'],
      serializers: {
        // The callback URL contains the authorization code, so query strings are never logged.
        req: (req) => ({ method: req.method, path: req.url?.split('?')[0], ip: req.ip }),
      },
    },
    // Only the gateway can reach this service, and it overwrites this header.
    trustProxy: true,
    bodyLimit: 128 * 1024,
    requestTimeout: 30_000,
    genReqId: () => crypto.randomUUID(),
  });

  const db = connect(config);
  db.on('error', (error) => app.log.error({ err: error }, 'idle database connection failed'));
  const kc = new KeycloakClient({
    baseUrl: config.keycloak.internalUrl,
    tokenRealm: config.keycloak.realm,
    realm: config.keycloak.realm,
    clientId: CLIENTS.service,
    clientSecret: secret('oidc_service_secret'),
  });
  const oidc = new Oidc(config);
  const sessionKey = secret('session_key');
  const sessions = new SessionStore(db, oidc, sessionKey);
  const directory = new Directory(config);
  const audit = new AuditLog(db, app.log);
  const policy = new AccessPolicy(kc);
  const apps = new AppService(kc, policy, config);
  const groups = new GroupService(kc, directory, policy);

  await app.register(cookie);
  await app.register(formbody);
  await app.register(rateLimit, { global: true, max: 600, timeWindow: '1 minute' });

  app.setErrorHandler(async (error: FastifyError | HttpError, request, reply) => {
    const known = error instanceof HttpError;
    const status = known ? error.status : (error.statusCode ?? 500);
    if (status >= 500) request.log.error({ err: error, cause: error.cause }, 'request failed');
    if (status === 403 && request.actor && !request.audited) {
      await audit
        .record({
          actorId: request.actor.id,
          actorName: request.actor.username,
          action: 'access.denied',
          targetType: 'endpoint',
          targetName: `${request.method} ${request.routeOptions.url}`,
          outcome: 'denied',
          detail: { reason: error.message },
          ip: request.ip,
          requestId: request.id,
        })
        .catch(() => {});
    }
    const body: ApiError = {
      error: known ? error.code : status < 500 ? 'bad_request' : 'internal',
      message:
        known || status < 500
          ? error.message
          : 'Something went wrong. Quote the request id when you report it.',
      fields: known ? error.fields : undefined,
      requestId: request.id,
    };
    return reply.code(status).send(body);
  });

  app.get('/healthz', async () => {
    await db.query('SELECT 1');
    return { status: 'ok' };
  });

  const authenticate = registerAuth(app, { config, oidc, sessions, sessionKey });
  await app.register(
    async (api) => {
      api.addHook('onRequest', authenticate);
      api.addHook('onSend', async (_request, reply) => {
        reply.header('cache-control', 'no-store');
      });
      registerRoutes(api, {
        config,
        db,
        audit,
        groups,
        apps,
        users: new UserService(kc, directory, policy, groups, apps),
        roles: new RoleService(kc, policy, apps),
        directory: new DirectoryService(kc, directory, groups, config),
        dashboard: new DashboardService(db, kc, directory, apps, audit),
      });
    },
    { prefix: '/api' },
  );

  const stop = new AbortController();
  const collector = new ActivityCollector(db, kc, app.log);
  const housekeeping = setInterval(() => {
    Promise.all([sessions.purge(), db.query('SELECT activity_purge()')]).catch((error) =>
      app.log.warn({ err: error }, 'housekeeping failed'),
    );
  }, HOUR);
  let running: Promise<void> = Promise.resolve();
  app.addHook('onReady', async () => {
    running = collector.run(stop.signal);
  });
  app.addHook('onClose', async () => {
    stop.abort();
    clearInterval(housekeeping);
    await running;
    await db.end();
  });
  return app;
}
