import { execFileSync } from 'node:child_process';
import dns from 'node:dns';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type APIResponse, type Browser, type BrowserContext, expect, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';

/** Browsers send *.localhost to this machine, as RFC 6761 recommends. Node asks DNS, so it is told here. */
const lookup = dns.promises.lookup;
dns.promises.lookup = ((host: string, options: object) =>
  lookup(host.endsWith('.localhost') ? '127.0.0.1' : host, options)) as typeof lookup;

const root = resolve(import.meta.dirname, '../..');
const port = process.env.HTTPS_PORT ?? '8443';
const domain = process.env.IAM_DOMAIN ?? 'iam.localhost';

export const CONSOLE = `https://console.${domain}:${port}`;
export const AUTH = `https://auth.${domain}:${port}`;
export const EXPENSES = `https://expenses.${domain}:${port}`;
export const MAIL = `https://mail.${domain}:${port}`;
export const REALM = `${AUTH}/realms/iam`;

export const secret = (name: string) => readFileSync(`${root}/secrets/${name}`, 'utf8').trim();

export function compose(...args: string[]): string {
  return execFileSync('docker', ['compose', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
}

/** Passwords and second factors chosen during the run, so single files can be repeated. */
interface Account {
  password: string;
  totp?: string;
  lastCode?: string;
}
const STATE = `${root}/tests/e2e/.accounts.json`;
const accounts: Record<string, Account> = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
export function remember(username: string, account: Partial<Account>) {
  accounts[username] = { ...accountOf(username), ...account };
  writeFileSync(STATE, JSON.stringify(accounts));
}
export function accountOf(username: string): Account {
  const initial = username === 'platform-admin' ? 'platform_admin_password' : 'demo_user_password';
  return accounts[username] ?? { password: secret(initial) };
}

/** Keycloak accepts a code once, so wait for the next one if this one was used before. */
async function code(username: string): Promise<string> {
  const { totp = '', lastCode } = accountOf(username);
  const generator = new TOTP({ secret: Secret.fromBase32(totp) });
  let value = generator.generate();
  while (value === lastCode) {
    await new Promise((done) => setTimeout(done, 1000));
    value = generator.generate();
  }
  remember(username, { lastCode: value });
  return value;
}

/** Completes whatever Keycloak asks for: password, forced change, enrolment or code. */
export async function signIn(page: Page, username: string, destination: string | RegExp) {
  const asked: string[] = [];
  const arrived = () =>
    typeof destination === 'string' ? page.url().startsWith(destination) : destination.test(page.url());
  for (let step = 0; step < 8 && !arrived(); step++) {
    const password = page.locator('#password');
    const newPassword = page.locator('#password-new');
    const enrol = page.locator('#totp');
    const otp = page.locator('#otp');
    await expect(password.or(newPassword).or(enrol).or(otp).first()).toBeVisible();
    const before = await page.content();
    if (await newPassword.isVisible()) {
      asked.push('new-password');
      const chosen = `Chosen-${crypto.randomUUID()}`;
      await newPassword.fill(chosen);
      await page.locator('#password-confirm').fill(chosen);
      remember(username, { password: chosen });
    } else if (await enrol.isVisible()) {
      asked.push('enrol');
      if (await page.locator('#mode-manual').isVisible()) await page.locator('#mode-manual').click();
      const key = (await page.locator('#kc-totp-secret-key').innerText()).replaceAll(/\s/g, '');
      remember(username, { totp: key });
      await page.locator('#totp').fill(await code(username));
    } else if (await otp.isVisible()) {
      asked.push('code');
      await otp.fill(await code(username));
    } else {
      asked.push('password');
      if (await page.locator('#username').isVisible()) await page.locator('#username').fill(username);
      await password.fill(accountOf(username).password);
    }
    await page.locator('#kc-login, #saveTOTPBtn, [type=submit]').first().click();
    await expect(async () => {
      expect(arrived() || (await page.content()) !== before).toBeTruthy();
    }).toPass();
    await page.waitForLoadState();
  }
  expect(arrived(), `stopped at ${page.url()} after ${asked.join(', ')}`).toBeTruthy();
  return asked;
}

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
const signedIn = new Map<string, StorageState>();

/** Opens the console, reusing an earlier session of the same person while it is still valid. */
export async function openConsole(browser: Browser, username: string, fresh = false): Promise<Page> {
  const context = await browser.newContext({ storageState: fresh ? undefined : signedIn.get(username) });
  const page = await context.newPage();
  await page.goto(CONSOLE);
  const signInButton = page.getByRole('button', { name: 'Sign in' });
  await expect(signInButton.or(page.getByRole('button', { name: 'Sign out' })).first()).toBeVisible();
  if (await signInButton.isVisible()) {
    await signInButton.click();
    await signIn(page, username, CONSOLE);
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    signedIn.set(username, await context.storageState());
  }
  return page;
}

/** Calls the API with the page's session, the way the console does. */
export function call(page: Page, method: string, path: string, data?: unknown): Promise<APIResponse> {
  return page.request.fetch(`${CONSOLE}/api${path}`, { method, data, headers: { origin: CONSOLE } });
}

export async function userId(page: Page, username: string): Promise<string> {
  const { items } = await (await call(page, 'GET', `/users?search=${username}`)).json();
  const match = items.find((u: { username: string }) => u.username === username);
  expect(match, `${username} exists`).toBeTruthy();
  return match.id;
}

const BASE_DN = 'dc=example,dc=org';
function ldap(command: string): string {
  return compose('exec', '-T', 'openldap', 'sh', '-c', `LDAPTLS_CACERT=/srv/ca/ca.crt ${command}`);
}

export function ldapSearch(base: string, filter: string, attributes = ''): string {
  return ldap(
    `ldapsearch -x -LLL -o ldif-wrap=no -H ldaps://openldap:1636 -D cn=console,ou=services,${BASE_DN} ` +
      `-y /run/secrets/ldap_console_password -b ou=${base},${BASE_DN} '${filter}' ${attributes}`,
  );
}

/** Signs in to the directory itself, the way a legacy application would. */
export function ldapBind(username: string, password: string): boolean {
  try {
    ldap(`ldapwhoami -x -H ldaps://openldap:1636 -D uid=${username},ou=people,${BASE_DN} -w '${password}'`);
    return true;
  } catch {
    return false;
  }
}
