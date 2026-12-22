import { isDashboardOnly } from '../appSurface';
import { fetchWithTimeout, isServiceMode } from '../data/serviceMode';
import type { Submission } from './schema';

export function feedbackEndpoint(): string | null {
  if (isServiceMode() && !isDashboardOnly()) return '/api/feedback';
  // Public builds have no private session. Only a build-time HTTPS origin may receive feedback.
  const raw = import.meta.env.VITE_FEEDBACK_ORIGIN?.trim().replace(/\/$/, '');
  if (!raw || !/^https:\/\/[a-zA-Z0-9.-]+(?::[0-9]+)?$/.test(raw)) return null;
  try {
    return new URL(raw).origin + '/api/feedback/public';
  } catch {
    return null;
  }
}

export async function feedbackPost<T>(url: string, body: object): Promise<T> {
  const external = !url.startsWith('/');
  let res: Response;
  try {
    res = await fetchWithTimeout(url, 15_000, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      credentials: external ? 'omit' : 'same-origin', mode: external ? 'cors' : 'same-origin',
      referrerPolicy: 'no-referrer', redirect: 'error',
    });
  } catch {
    throw new Error('未收到反馈服务的确认，请检查网络后重试。');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    if (res.status === 401) throw new Error('登录已失效，请重新登录后再试。');
    throw new Error(typeof data?.error === 'string' ? data.error : '反馈服务暂不可用，请稍后重试。');
  }
  return data as T;
}

export function newRequestId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
}

export async function submitFeedback(requestId: string, submission: Submission): Promise<string> {
  const endpoint = feedbackEndpoint();
  if (!endpoint) throw new Error('当前站点尚未接通反馈服务。');
  const data = await feedbackPost<{ id: string }>(endpoint, { requestId, ...submission });
  if (!/^FB-[A-F0-9]{12}$/.test(data.id)) throw new Error('没有收到有效的反馈编号，请重试。');
  return data.id;
}
