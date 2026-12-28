/**
 * HTTP client for the TimeVerse backend.
 *
 * - The access token lives only in memory; the refresh token is an httpOnly cookie that the
 *   backend sets on /api/auth. A 401 on a signed-in request triggers one refresh, then a retry.
 * - Every error is normalised to ApiError so pages can show `message` and branch on `code`.
 * - Bigint minute amounts are strings end to end; nothing here converts them.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly details: unknown;
  /** The parsed response body, for the few routes that return extra fields with an error (e.g. a retry challenge). */
  readonly body: unknown;
  constructor(status: number, message: string, code?: string, details?: unknown, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.body = body;
  }
}

type Json = Record<string, unknown>;

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

export function getAccessToken() { return accessToken; }
export function setAccessToken(token: string | null) {
  accessToken = token;
  listeners.forEach(fn => fn());
}
/** Pages subscribe so a forced sign-out (refresh failed) clears their state. */
export function onSessionChange(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }

function messageFrom(status: number, body: unknown): { message: string; code?: string; details?: unknown } {
  if (body && typeof body === 'object') {
    const b = body as Json;
    const text = typeof b.error === 'string' ? b.error : typeof b.message === 'string' ? b.message : undefined;
    const code = typeof b.code === 'string' ? b.code : undefined;
    return { message: text ?? `Request failed (${status})`, code, details: b.details ?? b.errors };
  }
  return { message: `Request failed (${status})` };
}

async function parse(res: Response): Promise<unknown> {
  if (res.status === 204) return null;
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

/** One refresh at a time; concurrent 401s wait for the same result. */
export async function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const res = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' });
        if (!res.ok) { setAccessToken(null); return false; }
        const body = await parse(res) as Json;
        if (typeof body?.accessToken !== 'string') { setAccessToken(null); return false; }
        setAccessToken(body.accessToken);
        return true;
      } catch {
        return false;
      } finally {
        refreshing = null;
      }
    })();
  }
  return refreshing;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  /** Public endpoints skip the bearer header and the refresh dance. */
  auth?: boolean;
  signal?: AbortSignal;
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, query, headers = {}, auth = true, signal } = options;
  let url = path;
  if (query) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') params.set(k, String(v));
    const qs = params.toString();
    if (qs) url += (url.includes('?') ? '&' : '?') + qs;
  }
  const run = async (): Promise<Response> => {
    const h: Record<string, string> = { Accept: 'application/json', ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (auth && accessToken) h.Authorization = `Bearer ${accessToken}`;
    return fetch(url, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'include',
      signal,
    });
  };
  let res = await run();
  if (res.status === 401 && auth && !path.startsWith('/api/auth/')) {
    if (await refreshSession()) res = await run();
  }
  const data = await parse(res);
  if (!res.ok) {
    const { message, code, details } = messageFrom(res.status, data);
    throw new ApiError(res.status, message, code, details, data);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, query?: RequestOptions['query'], options?: RequestOptions) => request<T>(path, { ...options, query }),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>(path, { ...options, method: 'POST', body }),
  patch: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>(path, { ...options, method: 'PATCH', body }),
  put: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>(path, { ...options, method: 'PUT', body }),
  del: <T>(path: string, options?: RequestOptions) => request<T>(path, { ...options, method: 'DELETE' }),
};

export function isApiError(e: unknown): e is ApiError { return e instanceof ApiError; }
export function errorMessage(e: unknown, fallback = 'Something went wrong. Please try again.') {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error && e.name === 'AbortError') return '';
  return fallback;
}
