import axios from 'axios';

let tokenGetter: () => Promise<string | null> = async () => null;

export function setAuthTokenProvider(fn: () => Promise<string | null>) {
  tokenGetter = fn;
}

export const api = axios.create({
  baseURL: '/api',
  timeout: 45000,
});

api.interceptors.request.use(async (config) => {
  const token = await tokenGetter();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export function extractErrorMessage(err: unknown, fallback = 'An unexpected error occurred.'): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as { error?: string } | undefined;
    if (data?.error) return data.error;
    return err.message || fallback;
  }
  if (err instanceof Error) return err.message;
  return fallback;
}
