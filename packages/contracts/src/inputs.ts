import { z } from 'zod';

const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => text(max).optional().default('');

/** Names end up in LDAP DNs and URLs, so the alphabet is deliberately small. */
export const slug = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{1,62}$/, 'Use 2 to 63 lowercase letters, digits or hyphens');

export const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,62}$/, 'Use 2 to 63 letters, digits, dots, hyphens or underscores')
  .refine((v) => !v.startsWith('service-account-'), 'This prefix is reserved for applications');

export const permissionName = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/, 'Use the form resource:action, for example invoices:approve');

const httpUrl = z.url({ protocol: /^https?$/ }).max(500);

/** Plain HTTP is only acceptable for loopback development, as RFC 9700 allows. */
export const redirectUri = httpUrl
  .refine((v) => !v.includes('*') && !v.includes('#'), 'Wildcards and fragments are not allowed')
  .refine((v) => {
    // Refinements also run on values the URL check above has already rejected.
    const u = URL.parse(v);
    if (!u) return true;
    return u.protocol === 'https:' || u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  }, 'Use https, except for localhost');

export const profileInput = z.object({
  firstName: text(100).min(1, 'Required'),
  lastName: text(100).min(1, 'Required'),
  email: z.email().max(254).toLowerCase(),
  jobTitle: optionalText(100),
  department: optionalText(100),
  employeeId: optionalText(50),
});

export const createUserInput = profileInput.extend({
  username,
  groupIds: z.array(z.uuid()).max(50).default([]),
});
export const updateUserInput = profileInput.partial().extend({ enabled: z.boolean().optional() });

export const userQuery = z.object({
  search: text(100).optional(),
  enabled: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const createGroupInput = z.object({
  name: slug,
  description: optionalText(250),
  parentId: z.uuid().nullable().default(null),
});
export const updateGroupInput = z.object({ description: text(250) });

export const createRoleInput = z.object({ name: slug, description: optionalText(250) });
export const updateRoleInput = z.object({ description: text(250) });
export const permissionRefs = z.object({ permissionIds: z.array(z.uuid()).max(500) });

export const createAppInput = z
  .object({
    clientId: slug,
    name: text(100).min(1, 'Required'),
    description: optionalText(250),
    /** web: server-side app with a secret. spa: browser or mobile app, PKCE only. service: machine to machine. */
    type: z.enum(['web', 'spa', 'service']),
    redirectUris: z.array(redirectUri).max(20).default([]),
  })
  .refine((v) => v.type === 'service' || v.redirectUris.length > 0, {
    path: ['redirectUris'],
    message: 'Add at least one redirect URI',
  });
export const updateAppInput = z.object({
  name: text(100).min(1).optional(),
  description: text(250).optional(),
  redirectUris: z.array(redirectUri).max(20).optional(),
  enabled: z.boolean().optional(),
});
export const createPermissionInput = z.object({ name: permissionName, description: optionalText(250) });

export const pageQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const auditQuery = pageQuery.extend({
  search: text(100).optional(),
  outcome: z.enum(['success', 'failure', 'denied']).optional(),
});
export const activityQuery = pageQuery.extend({
  search: text(100).optional(),
  kind: z.enum(['sign-in', 'admin']).default('sign-in'),
  result: z.enum(['success', 'error']).optional(),
});

export type CreateUserInput = z.input<typeof createUserInput>;
export type UpdateUserInput = z.input<typeof updateUserInput>;
export type CreateGroupInput = z.input<typeof createGroupInput>;
export type CreateRoleInput = z.input<typeof createRoleInput>;
export type CreateAppInput = z.input<typeof createAppInput>;
export type UpdateAppInput = z.input<typeof updateAppInput>;
export type CreatePermissionInput = z.input<typeof createPermissionInput>;
