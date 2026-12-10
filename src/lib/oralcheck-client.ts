import { supabase } from '@/lib/supabase-browser';

const BACKEND_PROXY_PREFIX = '/backend-api';

export class HttpResponseError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function authenticatedFetch<T>(path: string, options: RequestInit): Promise<T> {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (!session?.access_token) throw new Error('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');

  const headers = new Headers(options.headers);
  headers.set('Authorization', 'Bearer ' + session.access_token);
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (options.body && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, { ...options, headers });
  const result = await response.json().catch(() => null) as T & { error?: string } | null;
  if (!response.ok) {
    if (result?.error) throw new HttpResponseError(result.error, response.status);
    if (path.startsWith(BACKEND_PROXY_PREFIX) && response.status >= 500) {
      throw new Error(`Không kết nối được Backend API (HTTP ${response.status}). Hãy khởi động backend và kiểm tra BACKEND_URL.`);
    }
    throw new HttpResponseError(`Yêu cầu thất bại (HTTP ${response.status}).`, response.status);
  }
  if (!result) throw new Error('Máy chủ trả về dữ liệu không hợp lệ.');
  return result;
}

export function oralcheckFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  return authenticatedFetch(path, options);
}

export function backendFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return authenticatedFetch(`${BACKEND_PROXY_PREFIX}${normalizedPath}`, options);
}
