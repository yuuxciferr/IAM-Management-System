import { expect, test } from '@playwright/test';
import {
  accountOf,
  call,
  EXPENSES,
  ldapBind,
  ldapSearch,
  MAIL,
  openConsole,
  remember,
  signIn,
  userId,
} from './support.ts';

const NEWCOMER = 'rania.belkacem';

test('the break-glass administrator must replace the password and enrol a second factor', async ({
  browser,
}) => {
  const admin = await openConsole(browser, 'platform-admin');
  await expect(admin.getByRole('heading', { name: 'Overview' })).toBeVisible();
  expect(accountOf('platform-admin').totp).toBeTruthy();
});

test('an account created in the console exists in the directory and can sign in', async ({ browser }) => {
  const admin = await openConsole(browser, 'platform-admin');
  await admin.getByRole('link', { name: 'People' }).first().click();
  await admin.getByRole('button', { name: 'Add person' }).click();
  const form = admin.getByRole('dialog');
  await form.getByLabel('First name').fill('Rania');
  await form.getByLabel('Last name').fill('Belkacem');
  await form.getByLabel('Username').fill('Not valid!');
  await form.getByLabel('Email').fill('rania.belkacem@example.org');
  await form.getByLabel('Job title').fill('Data Analyst');
  await form.getByLabel('Department').fill('Finance');
  await form.getByLabel('Group').selectOption({ label: 'finance' });
  await form.getByRole('button', { name: 'Create account' }).click();
  await expect(form.getByText('Use 2 to 63 letters')).toBeVisible();
  await form.getByLabel('Username').fill(NEWCOMER);
  await form.getByRole('button', { name: 'Create account' }).click();
  const password = await admin.getByTestId('secret').innerText();
  remember(NEWCOMER, { password });
  await admin.getByRole('button', { name: 'Done' }).click();
  await expect(admin.getByRole('heading', { name: 'Rania Belkacem' })).toBeVisible();
  await expect(admin.getByText('From /finance')).toBeVisible();

  const entry = ldapSearch('people', `(uid=${NEWCOMER})`);
  expect(entry).toContain('cn: Rania Belkacem');
  expect(entry).toContain('title: Data Analyst');
  expect(ldapSearch('groups', '(cn=finance)', 'member')).toContain(`uid=${NEWCOMER}`);
  expect(ldapBind(NEWCOMER, password)).toBe(true);

  const page = await (await browser.newContext()).newPage();
  await page.goto(EXPENSES);
  expect(await signIn(page, NEWCOMER, EXPENSES)).toEqual(['password', 'new-password']);
  await expect(page.getByText('Signed in as Rania Belkacem')).toBeVisible();
  await expect(page.getByText('expenses:submit', { exact: true })).toBeVisible();
  // The password chosen in Keycloak was written through to the directory, and the old one is gone.
  expect(ldapBind(NEWCOMER, accountOf(NEWCOMER).password)).toBe(true);
  expect(ldapBind(NEWCOMER, password)).toBe(false);
});

test('profile changes reach the directory', async ({ browser }) => {
  const admin = await openConsole(browser, 'platform-admin');
  await admin.goto(`${new URL(admin.url()).origin}/users/${await userId(admin, NEWCOMER)}`);
  await admin.getByRole('button', { name: 'Edit' }).click();
  await admin.getByLabel('Job title').fill('Senior Data Analyst');
  await admin.getByLabel('Last name').fill('Belkacem Ziani');
  await admin.getByRole('button', { name: 'Save' }).click();
  await expect(admin.getByRole('heading', { name: 'Rania Belkacem Ziani' })).toBeVisible();
  const entry = ldapSearch('people', `(uid=${NEWCOMER})`);
  expect(entry).toContain('title: Senior Data Analyst');
  expect(entry).toContain('cn: Rania Belkacem Ziani');
});

test('disabling an account ends its sessions and blocks single sign-on and direct binds', async ({
  browser,
}) => {
  const admin = await openConsole(browser, 'platform-admin');
  const page = await (await browser.newContext()).newPage();
  await page.goto(EXPENSES);
  await signIn(page, NEWCOMER, EXPENSES);

  const id = await userId(admin, NEWCOMER);
  await admin.goto(`${new URL(admin.url()).origin}/users/${id}`);
  await admin.getByRole('button', { name: 'Disable' }).click();
  await admin.getByRole('button', { name: 'Disable account' }).click();
  await expect(admin.getByText('Disabled', { exact: true })).toBeVisible();

  await page.goto(EXPENSES);
  await expect(page.locator('#password')).toBeVisible();
  await page.locator('#username').fill(NEWCOMER);
  await page.locator('#password').fill(accountOf(NEWCOMER).password);
  await page.locator('#kc-login').click();
  await expect(page.getByText(/disabled|invalid/i).first()).toBeVisible();
  expect(ldapBind(NEWCOMER, accountOf(NEWCOMER).password)).toBe(false);
  expect((await (await call(admin, 'GET', '/directory')).json()).drift).toEqual([]);

  await admin.getByRole('button', { name: 'Enable' }).click();
  await expect(admin.getByText('Active', { exact: true })).toBeVisible();
  expect(ldapBind(NEWCOMER, accountOf(NEWCOMER).password)).toBe(true);
});

test('a password reset link arrives by email', async ({ browser }) => {
  const admin = await openConsole(browser, 'platform-admin');
  await admin.goto(`${new URL(admin.url()).origin}/users/${await userId(admin, NEWCOMER)}`);
  await admin.getByRole('button', { name: 'Reset password' }).click();
  await admin.getByRole('button', { name: /Email a link/ }).click();
  await expect(admin.getByText(/A link was sent/)).toBeVisible();

  const inbox = await (await admin.request.get(`${MAIL}/api/v1/messages`)).json();
  const mail = await (await admin.request.get(`${MAIL}/api/v1/message/${inbox.messages[0].ID}`)).json();
  expect(mail.To[0].Address).toBe('rania.belkacem@example.org');
  const link = /https:\/\/\S+action-token\S+/.exec(mail.Text)?.[0];
  const page = await (await browser.newContext()).newPage();
  await page.goto(link ?? '');
  await page.getByRole('link', { name: /proceed/i }).click();
  const chosen = `Chosen-${crypto.randomUUID()}`;
  await page.locator('#password-new').fill(chosen);
  await page.locator('#password-confirm').fill(chosen);
  await page.locator('[type=submit]').first().click();
  await expect(page.getByText(/updated/i).first()).toBeVisible();
  remember(NEWCOMER, { password: chosen });
  expect(ldapBind(NEWCOMER, chosen)).toBe(true);
});

test('deleting an account removes it from the directory and its groups', async ({ browser }) => {
  const admin = await openConsole(browser, 'platform-admin');
  await admin.goto(`${new URL(admin.url()).origin}/users/${await userId(admin, NEWCOMER)}`);
  await admin.getByRole('button', { name: 'Delete' }).click();
  await admin.getByRole('button', { name: 'Delete account' }).click();
  await expect(admin.getByRole('heading', { name: 'People' })).toBeVisible();
  expect(ldapSearch('people', `(uid=${NEWCOMER})`)).not.toContain('dn:');
  expect(ldapSearch('groups', '(cn=finance)', 'member')).not.toContain(NEWCOMER);
});
