import type { KeycloakClient } from '../keycloak/client.ts';

/** Bump the suffix when the definition changes: a bound flow cannot be edited in place safely. */
export const BROWSER_FLOW = 'iam-browser-v1';

interface Execution {
  id: string;
  displayName: string;
  providerId?: string;
  authenticationFlow?: boolean;
  requirement: string;
}

/**
 * Browser sign-in with step-up authentication. Applications get a password sign-in by default and
 * ask for `acr=mfa` when they need a second factor. One session serves both levels, so signing in
 * to a low-risk application first cannot be used to skip the second factor of a sensitive one.
 *
 *   cookie                        ALTERNATIVE
 *   forms                         ALTERNATIVE
 *     level 1 (password)          CONDITIONAL
 *     level 2 (one-time code)     CONDITIONAL
 */
export async function ensureBrowserFlow(kc: KeycloakClient): Promise<void> {
  const flows = await kc.get<{ alias: string }[]>('/authentication/flows');
  if (flows.some((f) => f.alias === BROWSER_FLOW)) return;

  await kc.post('/authentication/flows', {
    alias: BROWSER_FLOW,
    description: 'Password sign-in with step-up to a second factor',
    providerId: 'basic-flow',
    topLevel: true,
    builtIn: false,
  });
  const alias = (suffix: string) => (suffix ? `${BROWSER_FLOW} ${suffix}` : BROWSER_FLOW);
  const path = (suffix: string) => `/authentication/flows/${encodeURIComponent(alias(suffix))}/executions`;
  const addStep = (flow: string, provider: string) => kc.post(`${path(flow)}/execution`, { provider });
  const addFlow = (parent: string, name: string) =>
    kc.post(`${path(parent)}/flow`, {
      alias: alias(name),
      type: 'basic-flow',
      provider: 'registration-page-form',
    });

  await addStep('', 'auth-cookie');
  await addFlow('', 'forms');
  await addFlow('forms', 'level 1');
  await addStep('level 1', 'conditional-level-of-authentication');
  await addStep('level 1', 'auth-username-password-form');
  await addFlow('forms', 'level 2');
  await addStep('level 2', 'conditional-level-of-authentication');
  await addStep('level 2', 'auth-otp-form');

  const require = async (flow: string, match: (e: Execution) => boolean, requirement: string) => {
    const executions = await kc.get<Execution[]>(path(flow));
    const execution = executions.find(match);
    if (!execution) throw new Error(`Execution missing in ${alias(flow)}`);
    await kc.put(path(flow), { ...execution, requirement });
    return execution.id;
  };
  await require('', (e) => e.providerId === 'auth-cookie', 'ALTERNATIVE');
  await require('', (e) => e.displayName === alias('forms'), 'ALTERNATIVE');
  for (const [name, level, maxAge, form] of [
    // The password lasts for the whole session, the second factor for an hour.
    ['level 1', '1', '36000', 'auth-username-password-form'],
    ['level 2', '2', '3600', 'auth-otp-form'],
  ] as const) {
    await require('forms', (e) => e.displayName === alias(name), 'CONDITIONAL');
    const condition = await require(name, (e) =>
      e.providerId === 'conditional-level-of-authentication', 'REQUIRED');
    await kc.post(`/authentication/executions/${condition}/config`, {
      alias: `${BROWSER_FLOW} loa ${level}`,
      config: { 'loa-condition-level': level, 'loa-max-age': maxAge },
    });
    await require(name, (e) => e.providerId === form, 'REQUIRED');
  }
}
