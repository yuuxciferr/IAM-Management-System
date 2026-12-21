import { conflict, HttpError, notFound, upstream } from '../errors.ts';

type Query = Record<string, string | number | boolean | undefined>;

interface Options {
  baseUrl: string;
  /** Realm that issues the admin token. */
  tokenRealm: string;
  /** Realm that is administered. */
  realm: string;
  clientId: string;
  clientSecret: string;
}

/** Thin Admin REST client: one cached service token, timeouts, and errors mapped to HTTP semantics. */
export class KeycloakClient {
  readonly #options: Options;
  #token: { value: string; expiresAt: number } | undefined;
  #pending: Promise<string> | undefined;

  constructor(options: Options) {
    this.#options = options;
  }

  get<T>(path: string, query?: Query): Promise<T> {
    return this.#json<T>('GET', path, undefined, query);
  }

  post<T = void>(path: string, body?: unknown, query?: Query): Promise<T> {
    return this.#json<T>('POST', path, body, query);
  }

  put<T = void>(path: string, body?: unknown, query?: Query): Promise<T> {
    return this.#json<T>('PUT', path, body, query);
  }

  delete(path: string, body?: unknown): Promise<void> {
    return this.#json<void>('DELETE', path, body);
  }

  /** Creates a resource and returns the id Keycloak puts in the Location header. */
  async create(path: string, body: unknown): Promise<string> {
    const response = await this.request('POST', path, body);
    await response.arrayBuffer();
    const id = response.headers.get('location')?.split('/').pop();
    if (!id) throw upstream('Keycloak did not return the id of the new resource');
    return id;
  }

  async find<T>(path: string, query?: Query): Promise<T | undefined> {
    try {
      return await this.get<T>(path, query);
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return undefined;
      throw error;
    }
  }

  async #json<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
    const response = await this.request(method, path, body, query);
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** `path` is relative to the administered realm. An absolute "/realms" path addresses the server. */
  async request(method: string, path: string, body?: unknown, query?: Query): Promise<Response> {
    const base = `${this.#options.baseUrl}/admin/realms`;
    const url = new URL(
      path.startsWith('@') ? `${base}${path.slice(1)}` : `${base}/${this.#options.realm}${path}`,
    );
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    let response = await this.#send(method, url, body, await this.#accessToken());
    if (response.status === 401) {
      this.#token = undefined;
      response = await this.#send(method, url, body, await this.#accessToken());
    }
    if (response.ok) return response;
    throw await toError(method, url, response);
  }

  async #send(method: string, url: URL, body: unknown, token: string): Promise<Response> {
    try {
      return await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (cause) {
      throw Object.assign(upstream('The identity provider is not responding'), { cause });
    }
  }

  async #accessToken(): Promise<string> {
    if (this.#token && this.#token.expiresAt > Date.now() + 10_000) return this.#token.value;
    this.#pending ??= this.#fetchToken().finally(() => {
      this.#pending = undefined;
    });
    return this.#pending;
  }

  async #fetchToken(): Promise<string> {
    const { baseUrl, tokenRealm, clientId, clientSecret } = this.#options;
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/realms/${tokenRealm}/protocol/openid-connect/token`, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: clientId,
          client_secret: clientSecret,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (cause) {
      throw Object.assign(upstream('The identity provider is not responding'), { cause });
    }
    if (!response.ok) throw upstream(`The identity provider refused ${clientId} (${response.status})`);
    const token = (await response.json()) as { access_token: string; expires_in: number };
    this.#token = { value: token.access_token, expiresAt: Date.now() + token.expires_in * 1000 };
    return token.access_token;
  }
}

async function toError(method: string, url: URL, response: Response): Promise<Error> {
  const text = await response.text();
  let message = '';
  try {
    const body = JSON.parse(text) as { errorMessage?: string; error_description?: string; error?: string };
    message = body.errorMessage ?? body.error_description ?? body.error ?? '';
  } catch {
    // Not every Keycloak error has a JSON body.
  }
  if (response.status === 404) return notFound('The requested item');
  if (response.status === 409) return conflict(message || 'An item with this name already exists');
  if (response.status === 400)
    return new HttpError(400, 'rejected', message || 'Keycloak rejected the request');
  return Object.assign(upstream('The identity provider could not complete the request'), {
    cause: new Error(`${method} ${url.pathname} returned ${response.status}: ${text.slice(0, 500)}`),
  });
}
