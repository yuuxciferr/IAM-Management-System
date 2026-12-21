import { expect, test } from '@playwright/test';
import { CONSOLE, call, compose, EXPENSES, openConsole, userId } from './support.ts';

test('repeated failures lock the account and show up for administrators', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto(EXPENSES);
  for (let i = 0; i < 6; i++) {
    await page.locator('#username').fill('mehdi.amrani');
    await page.locator('#password').fill(`wrong-${i}`);
    await page.locator('#kc-login').click();
    await expect(page.getByText(/invalid/i).first()).toBeVisible();
  }
  const admin = await openConsole(browser, 'platform-admin');
  const id = await userId(admin, 'mehdi.amrani');
  expect((await (await call(admin, 'GET', `/users/${id}`)).json()).lockedOut).toBe(true);
  await expect(async () => {
    const { suspicious } = await (await call(admin, 'GET', '/dashboard')).json();
    expect(suspicious.map((s: { subject: string }) => s.subject)).toContain('mehdi.amrani');
  }).toPass({ timeout: 20_000 });

  await admin.goto(`${CONSOLE}/users/${id}`);
  await admin.getByRole('button', { name: 'Unlock' }).click();
  await expect(admin.getByText('Temporarily locked')).toBeHidden();
});

test('the audit trail cannot be rewritten by the application and detects tampering', async ({ browser }) => {
  const admin = await openConsole(browser, 'platform-admin');
  await admin.goto(`${CONSOLE}/audit`);
  await admin.getByRole('button', { name: 'Verify integrity' }).click();
  await expect(admin.getByText(/All \d+ entries are intact/)).toBeVisible();

  const sql = (user: string, statement: string) =>
    compose(
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      user,
      '-d',
      'iam',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      statement,
    );
  const asApp = (statement: string) => sql('postgres', `SET ROLE iam_app; ${statement}`);
  expect(() => asApp("UPDATE audit_log SET actor_name = 'x'")).toThrow(/permission denied/);
  expect(() => asApp('DELETE FROM audit_log')).toThrow(/permission denied/);
  expect(() => asApp("INSERT INTO audit_log (id, actor_name) VALUES (1, 'x')")).toThrow(/permission denied/);

  // Even a database superuser who disables the trigger leaves a trace.
  const change = (from: string, to: string) =>
    sql(
      'postgres',
      `SET session_replication_role = replica; UPDATE audit_log SET actor_name = '${to}' WHERE id = 2 AND actor_name = '${from}'`,
    );
  const verify = async () => (await call(admin, 'GET', '/audit/verify')).json();
  change('platform-admin', 'someone-else');
  expect((await verify()).brokenAt).toBe(2);
  change('someone-else', 'platform-admin');
  expect((await verify()).brokenAt).toBeNull();
});

test('the break-glass administrator can work while the directory is down', async ({ browser }) => {
  compose('stop', 'openldap');
  try {
    const admin = await openConsole(browser, 'platform-admin', true);
    await admin.goto(`${CONSOLE}/directory`);
    await expect(admin.getByText('Not reachable')).toBeVisible({ timeout: 30_000 });
  } finally {
    compose('start', 'openldap');
  }
  await expect(async () => {
    const page = await openConsole(browser, 'platform-admin');
    const status = await (await call(page, 'GET', '/directory')).json();
    await page.context().close();
    expect(status.reachable).toBe(true);
  }).toPass({ timeout: 45_000 });
});
