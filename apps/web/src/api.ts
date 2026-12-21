import type { ApiError, Me, Permission } from '@iam/contracts';
import { type QueryKey, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, use } from 'react';
import { useToast } from './ui/toast.tsx';

export class RequestError extends Error {
  readonly status: number;
  readonly body: Partial<ApiError>;

  constructor(status: number, body: Partial<ApiError>) {
    super(body.message ?? 'The server could not be reached. Try again in a moment.');
    this.status = status;
    this.body = body;
  }
}

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(path.startsWith('/auth/') ? path : `/api${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    // The gateway answers with plain text when the API is restarting.
  }
  if (!response.ok) throw new RequestError(response.status, (data as Partial<ApiError>) ?? {});
  return data as T;
}

/** Builds a query string and leaves out empty values. */
export function query(values: Record<string, string | number | undefined | null>): string {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return entries.length ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)]))}` : '';
}

/** Cache keys are the path split into segments, so invalidating ["users"] covers every user query. */
export function useApi<T>(path: string, options: { enabled?: boolean; refetchInterval?: number } = {}) {
  return useQuery<T, RequestError>({ queryKey: toKey(path), queryFn: () => api<T>(path), ...options });
}

const toKey = (path: string): QueryKey => path.split(/[/?]/).filter(Boolean);

interface Change<V> {
  request: (input: V) => [path: string, method: string, body?: unknown];
  /** Top-level resources that may look different afterwards. */
  affects: string[];
  done?: string;
}

export function useChange<V = void, R = void>({ request, affects, done }: Change<V>) {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation<R, RequestError, V>({
    mutationFn: (input) => api<R>(...request(input)),
    onSuccess: async () => {
      if (done) toast({ kind: 'ok', text: done });
      await Promise.all(
        [...affects, 'dashboard', 'audit'].map((key) => client.invalidateQueries({ queryKey: [key] })),
      );
    },
    onError: (error) => {
      if (!error.body.fields) toast({ kind: 'error', text: error.message });
    },
  });
}

export const MeContext = createContext<Me | null>(null);

export function useMe(): Me {
  const me = use(MeContext);
  if (!me) throw new Error('useMe needs a signed-in user');
  return me;
}

/** Hides what the person cannot do. The API makes the actual decision. */
export function useCan(): (permission: Permission) => boolean {
  const { permissions } = useMe();
  return (permission) => permissions.includes(permission);
}
