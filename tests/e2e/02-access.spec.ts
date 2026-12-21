import { expect, test } from '@playwright/test';
import { AUTH, CONSOLE, call, EXPENSES, ldapSearch, openConsole, REALM, signIn, userId } from './support.ts';

test('one sign-in covers every application, and a sensitive one asks for more', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto(EXPENSES);
  expect(await signIn(page, 'karim.benali', EXPENSES)).toEqual(['password']);

  // The console needs a second factor. The password is not asked for again.
  await page.goto(CONSOLE);
  await page.getByRole('button', { name: 'Sign in' }).click();
  expect(await signIn(page, 'karim.benali', CONSOLE)).toEqual(['enrol']);
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();

  // Signing out of one application signs out of the other.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await page.goto(EXPENSES);
  await expect(page.locator('#password')).toBeVisible();
});

test('someone without administration roles gets no access', async ({ browser }) => {
  const page = await openConsole(browser, 'david.okafor');
  await expect(page.getByRole('heading', { name: 'No access to this console' })).toBeVisible();
  expect((await call(page, 'GET', '/users')).status()).toBe(403);
});

test('delegated administrators cannot raise their own or other access', async ({ browser }) => {
  const admin = await openConsole(browser, 'platform-admin');
  const roles: { id: string; name: string }[] = await (await call(admin, 'GET', '/roles')).json();
  const role = (name: string) => roles.find((r) => r.name === name)?.id;

  const operator = await openConsole(browser, 'karim.benali');
  const self = await userId(operator, 'karim.benali');
  const other = await userId(operator, 'nora.lind');
  const root = await userId(operator, 'platform-admin');
  const denied = async (method: string, path: string, data?: unknown) => {
    const response = await call(operator, method, path, data);
    expect(response.status(), `${method} ${path}`).toBe(403);
  };

  await denied('PUT', `/users/${other}/roles/${role('iam-super-admin')}`);
  await denied('PUT', `/users/${self}/roles/${role('employee')}`);
  await denied('POST', `/users/${root}/password-reset`, { method: 'temporary' });
  await denied('DELETE', `/users/${root}/mfa`);
  await denied('DELETE', `/users/${root}`);
  await denied('PATCH', `/users/${root}`, { email: 'attacker@example.org' });
  await denied('GET', '/audit');

  // A group is not a way around it: /risk grants auditing, which this operator lacks.
  const groups: { id: string; name: string }[] = await (await call(operator, 'GET', '/groups')).json();
  const risk = groups.find((g) => g.name === 'risk')?.id;
  await denied('PUT', `/users/${other}/groups/${risk}`);

  // Neither is a new role: it cannot contain permissions its author lacks.
  const created = await (await call(operator, 'POST', '/roles', { name: 'backdoor' })).json();
  const permissions: { id: string; name: string }[] = await (
    await call(operator, 'GET', '/permissions')
  ).json();
  const id = (name: string) => permissions.find((p) => p.name === name)?.id;
  await denied('PUT', `/roles/${created.id}/permissions`, { permissionIds: [id('audit:read')] });
  expect(
    (
      await call(operator, 'PUT', `/roles/${created.id}/permissions`, { permissionIds: [id('users:read')] })
    ).status(),
  ).toBe(204);
  expect((await call(operator, 'DELETE', `/roles/${created.id}`)).status()).toBe(204);
  await denied('DELETE', `/roles/${role('iam-auditor')}`);

  // What they are allowed to do still works.
  expect((await call(operator, 'PUT', `/users/${other}/roles/${role('expense-approver')}`)).status()).toBe(
    204,
  );
  expect((await call(operator, 'DELETE', `/users/${other}/roles/${role('expense-approver')}`)).status()).toBe(
    204,
  );

  const audit = await (await call(admin, 'GET', '/audit?outcome=denied&search=karim')).json();
  expect(audit.items.length).toBeGreaterThanOrEqual(8);
});

test('requests from other origins are refused', async ({ browser }) => {
  const admin = await openConsole(browser, 'platform-admin');
  const attempts: Record<string, string>[] = [{}, { origin: EXPENSES }];
  for (const headers of attempts) {
    const response = await admin.request.fetch(`${CONSOLE}/api/roles`, {
      method: 'POST',
      data: { name: 'x1' },
      headers,
    });
    expect(response.status()).toBe(403);
  }
});

test('a revoked role stops working for changes immediately', async ({ browser }) => {
  const admin = await openConsole(browser, 'platform-admin');
  const helpdesk = await openConsole(browser, 'lina.moreau');
  const target = await userId(helpdesk, 'tom.weber');
  const lina = await userId(admin, 'lina.moreau');
  const group = (await (await call(admin, 'GET', `/users/${lina}`)).json()).groups[0].id;
  expect((await call(helpdesk, 'DELETE', `/users/${target}/sessions`)).status()).toBe(204);

  expect((await call(admin, 'DELETE', `/users/${lina}/groups/${group}`)).status()).toBe(204);
  await helpdesk.waitForTimeout(16_000);
  expect((await call(helpdesk, 'DELETE', `/users/${target}/sessions`)).status()).toBe(403);
  expect((await call(admin, 'PUT', `/users/${lina}/groups/${group}`)).status()).toBe(204);
});

test('groups, roles and permissions work together', async ({ browser }) => {
  const admin = await openConsole(browser, 'platform-admin');
  await admin.goto(`${CONSOLE}/groups`);
  await admin.getByRole('button', { name: 'New group' }).click();
  await admin.getByLabel('Name').fill('contractors');
  await admin.getByLabel('Description').fill('External staff');
  await admin.getByLabel('Inside').selectOption({ label: '/engineering' });
  await admin.getByRole('button', { name: 'Create group' }).click();
  await expect(admin.getByRole('heading', { name: 'contractors' })).toBeVisible();
  await expect(admin.getByText('Inherited from a parent group')).toBeVisible();
  expect(ldapSearch('groups', '(cn=engineering)', 'member')).toContain('cn=contractors');

  await admin.goto(`${CONSOLE}/roles`);
  await admin.getByRole('button', { name: 'New role' }).click();
  await admin.getByLabel('Name').fill('travel-desk');
  await admin.getByRole('button', { name: 'Create role' }).click();
  await admin.getByRole('button', { name: 'Choose permissions' }).click();
  await admin.getByRole('checkbox', { name: /expenses:approve/ }).check();
  await admin.getByRole('button', { name: 'Save permissions' }).click();
  await expect(admin.getByRole('dialog')).toBeHidden();
  await expect(admin.getByText('expenses:approve')).toBeVisible();

  await admin.goto(`${CONSOLE}/groups`);
  await admin.getByRole('link', { name: /contractors/ }).click();
  await admin.getByLabel('Grant a role').selectOption({ label: 'travel-desk' });
  await expect(admin.getByRole('button', { name: 'Revoke travel-desk' })).toBeVisible();
  const group = admin.url().split('/').pop();
  const ines = await userId(admin, 'ines.garcia');
  expect((await call(admin, 'PUT', `/users/${ines}/groups/${group}`)).status()).toBe(204);

  const page = await (await browser.newContext()).newPage();
  await page.goto(EXPENSES);
  await signIn(page, 'ines.garcia', EXPENSES);
  await expect(page.getByText('expenses:approve, expenses:submit')).toBeVisible();

  await admin.getByRole('button', { name: 'Delete' }).click();
  await admin.getByRole('button', { name: 'Delete group' }).click();
  await expect(admin.getByRole('heading', { name: 'Groups' })).toBeVisible();
  expect(ldapSearch('groups', '(cn=contractors)')).not.toContain('dn:');
  expect(ldapSearch('groups', '(cn=engineering)', 'member')).not.toContain('contractors');
  const role = (await (await call(admin, 'GET', '/roles')).json()).find(
    (r: { name: string }) => r.name === 'travel-desk',
  );
  expect((await call(admin, 'DELETE', `/roles/${role.id}`)).status()).toBe(204);
});

test('a registered service can call the API with exactly the access it was given', async ({ browser }) => {
  const admin = await openConsole(browser, 'platform-admin');
  await admin.goto(`${CONSOLE}/apps`);
  await admin.getByRole('button', { name: 'Register application' }).click();
  await admin.getByRole('radio', { name: /Service/ }).check();
  await admin.getByLabel('Name', { exact: true }).fill('HR import');
  await admin.getByLabel('Client ID').fill('hr-import');
  await admin.getByRole('button', { name: 'Register', exact: true }).click();
  const secret = await admin.getByTestId('secret').innerText();
  await admin.getByRole('button', { name: 'Done' }).click();
  await admin.getByRole('link', { name: 'Manage what this service may do' }).click();
  await admin.getByLabel('Grant a role').selectOption({ label: 'iam-helpdesk' });
  await expect(admin.getByRole('button', { name: 'Revoke iam-helpdesk' })).toBeVisible();

  const token = async () => {
    const response = await admin.request.post(`${REALM}/protocol/openid-connect/token`, {
      form: { grant_type: 'client_credentials', client_id: 'hr-import', client_secret: secret },
    });
    return (await response.json()).access_token as string;
  };
  const bare = await (await browser.newContext()).newPage();
  const headers = { authorization: `Bearer ${await token()}` };
  expect((await bare.request.get(`${CONSOLE}/api/users`, { headers })).status()).toBe(200);
  expect((await bare.request.get(`${CONSOLE}/api/audit`, { headers })).status()).toBe(403);
  expect(
    (await bare.request.get(`${CONSOLE}/api/users`, { headers: { authorization: 'Bearer x' } })).status(),
  ).toBe(401);

  // Its secret is as powerful as its roles, so an operator with fewer permissions cannot replace it.
  await admin.getByLabel('Grant a role').selectOption({ label: 'iam-auditor' });
  await expect(admin.getByRole('button', { name: 'Revoke iam-auditor' })).toBeVisible();
  const operator = await openConsole(browser, 'karim.benali');
  const app = (await (await call(admin, 'GET', '/apps')).json()).find(
    (a: { clientId: string }) => a.clientId === 'hr-import',
  );
  expect((await call(operator, 'POST', `/apps/${app.id}/secret`)).status()).toBe(403);
  expect((await call(admin, 'DELETE', `/apps/${app.id}`)).status()).toBe(204);
});

test('operational and administrative endpoints of Keycloak are not public', async ({ request }) => {
  for (const path of [
    '/admin/',
    '/admin/realms/iam/users',
    '/realms/master',
    '/realms/iam/../master',
    '/realms/iam/%2e%2e/master',
    '/realms/iam/..;/master',
    '//admin/',
    '/metrics',
    '/health',
  ]) {
    expect([400, 404], path).toContain((await request.get(`${AUTH}${path}`)).status());
  }
  expect((await request.post(`${CONSOLE}/auth/backchannel-logout`)).status()).toBe(404);
});
