import axios, { CanceledError, isAxiosError } from 'axios';
import type { InternalAxiosRequestConfig } from 'axios';
import type { TokenResponse } from './auth';

const ACCESS_TOKEN_KEY = 'movie_service_access_token';
export const SESSION_EXPIRED_EVENT = 'movie-service:session-expired';
let sessionVersion = 0;
let pendingRefresh: { version: number; promise: Promise<string> } | null = null;

type SessionRequest = InternalAxiosRequestConfig & {
  sessionVersion?: number;
  retried?: boolean;
};

export const getAccessToken = () => sessionStorage.getItem(ACCESS_TOKEN_KEY);
export const getSessionVersion = () => sessionVersion;
export const invalidateSessionRequests = () => { sessionVersion += 1; };

export const saveAccessToken = (token: string) => {
  invalidateSessionRequests();
  sessionStorage.setItem(ACCESS_TOKEN_KEY, token);
};

export const clearSession = () => {
  invalidateSessionRequests();
  sessionStorage.removeItem(ACCESS_TOKEN_KEY);
  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
};

export const httpClient = axios.create({
  baseURL: '/api',
  timeout: 10000,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});

const refreshClient = axios.create({
  baseURL: '/api',
  timeout: 10000,
  withCredentials: true,
  headers: { 'X-Requested-With': 'XMLHttpRequest' },
});

function readAccessSession(token: unknown) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  try {
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims: { sub?: unknown; sid?: unknown } = JSON.parse(atob(payload));
    if (typeof claims.sub === 'string' && claims.sub && typeof claims.sid === 'string' && claims.sid) {
      return { userId: claims.sub, sessionId: claims.sid };
    }
  } catch {
    return null;
  }
  return null;
}

export const refreshAccessToken = (): Promise<string> => {
  const version = sessionVersion;
  if (pendingRefresh?.version === version) return pendingRefresh.promise;
  const previousToken = getAccessToken();
  const previousSession = previousToken === null ? null : readAccessSession(previousToken);

  const promise = refreshClient.post<TokenResponse>('/auth/refresh')
    .then(({ data }) => {
      if (sessionVersion !== version) throw new CanceledError('Сессия изменена');
      if (previousToken !== null) {
        const nextSession = readAccessSession(data.access_token);
        if (!previousSession || nextSession?.userId !== previousSession.userId
          || nextSession.sessionId !== previousSession.sessionId) {
          clearSession();
          throw new CanceledError('Сессия изменена');
        }
      }
      sessionStorage.setItem(ACCESS_TOKEN_KEY, data.access_token);
      return data.access_token;
    })
    .catch((error: unknown) => {
      if (sessionVersion === version && isAxiosError(error) && error.response?.status === 401) {
        clearSession();
      }
      throw error;
    })
    .finally(() => {
      if (pendingRefresh?.promise === promise) pendingRefresh = null;
    });
  pendingRefresh = { version, promise };
  return promise;
};

const isAuthAction = (url?: string) => /^\/auth\/(login|register|refresh|logout)(?:\?|$)/.test(url ?? '');

httpClient.interceptors.request.use((config: SessionRequest) => {
  if (config.retried && config.sessionVersion !== sessionVersion) {
    throw new CanceledError('Сессия изменена');
  }
  if (!isAuthAction(config.url)) {
    const token = getAccessToken();
    if (token) config.headers.set('Authorization', `Bearer ${token}`);
    else config.headers.delete('Authorization');
    config.sessionVersion = sessionVersion;
  }
  return config;
});

httpClient.interceptors.response.use(undefined, async (error: unknown) => {
  if (!isAxiosError(error)) throw error;
  const config = error.config as SessionRequest | undefined;
  if (error.response?.status !== 401 || !config || isAuthAction(config.url)
    || !config.headers.has('Authorization') || config.sessionVersion !== sessionVersion) {
    throw error;
  }
  if (config.retried) {
    clearSession();
    throw error;
  }
  config.retried = true;
  const version = sessionVersion;
  let token = getAccessToken();
  if (!token || config.headers.get('Authorization') === `Bearer ${token}`) {
    token = await refreshAccessToken();
  }
  if (version !== sessionVersion) throw new CanceledError('Сессия изменена');
  config.headers.set('Authorization', `Bearer ${token}`);
  return httpClient.request(config);
});
