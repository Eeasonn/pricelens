// Independent, loopback-only build. This entry is never used by GitHub Pages.
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App, Button, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import '../assets/fonts/fonts.css';
import '../index.css';
import '../pages/admin/adminShell.css';
import FeedbackPage from '../pages/admin/FeedbackPage';
import PriceAgentMark, { BRAND_NAME } from '../components/PriceAgentMark';
import { fetchWithTimeout } from '../data/serviceMode';
import { color, font, radius } from '../theme/tokens';
import './console.css';

const sessionKey = 'pa.review.session';
let ticket = location.hash.slice(1);
history.replaceState(null, '', '/');
const closed = '本次管理已结束。请在已配对的 Mac 上双击「反馈管理.command」重新打开。';
const expiredEvent = 'pa:review-ended';

async function post<T>(path: string, body: object): Promise<T> {
  if (!/^\/api\/(?:review\/(?:session|exit)|feedback\/(?:inbox|detail|update))$/.test(path)) {
    throw new Error('无效的管理操作');
  }
  const session = sessionStorage.getItem(sessionKey);
  let res: Response;
  try {
    res = await fetchWithTimeout(path, 15_000, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(session && { Authorization: 'Bearer ' + session }) },
      credentials: 'omit', redirect: 'error', cache: 'no-store', mode: 'same-origin', referrerPolicy: 'no-referrer',
    });
  } catch {
    throw new Error('无法连接本机管理台。请重新打开「反馈管理.command」。');
  }
  if (res.status === 401) {
    window.dispatchEvent(new Event(expiredEvent));
    throw new Error(closed);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || '暂时无法读取反馈，请刷新重试。');
  return data as T;
}

function Console() {
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState('正在验证本机…');

  useEffect(() => {
    const end = () => {
      sessionStorage.removeItem(sessionKey);
      setReady(false);
      setStatus(closed);
    };
    window.addEventListener(expiredEvent, end);
    let timer: number;
    void post<{ session: string; expiresIn: number }>('/api/review/session', { ticket })
      .then(data => {
        sessionStorage.setItem(sessionKey, data.session);
        setReady(true);
        timer = window.setTimeout(end, data.expiresIn * 1000);
      }).catch(err => setStatus(err.message));
    ticket = '';
    // Restored tabs must validate the device session again.
    const restored = (event: PageTransitionEvent) => { if (event.persisted) location.reload(); };
    window.addEventListener('pageshow', restored);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(expiredEvent, end);
      window.removeEventListener('pageshow', restored);
    };
  }, []);

  function exit() {
    void post('/api/review/exit', {}).catch(() => undefined);
    window.dispatchEvent(new Event(expiredEvent));
  }

  return (
    <div className="pa-private-console">
      <header>
        <PriceAgentMark size={22} />
        <strong>{BRAND_NAME}</strong>
        <span className="lpl-version-mark">v0.8 beta</span>
        <span>私有管理台</span>
        {ready && <Button type="text" onClick={exit}>退出</Button>}
      </header>
      <main className="lpl-admin-main">
        {ready ? <FeedbackPage post={post} /> : <p role="status">{status}</p>}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <ConfigProvider locale={zhCN} theme={{ token: {
    colorPrimary: color.ink, colorLink: color.link, colorError: color.error, colorWarning: color.warning,
    fontFamily: font.family, borderRadius: radius.control, colorText: color.ink, colorTextSecondary: color.body,
    colorBgLayout: color.canvasSoft, colorBgContainer: color.canvas,
    colorBorder: color.hairline, colorBorderSecondary: color.hairline,
  } }}>
    <App component={false}><Console /></App>
  </ConfigProvider>,
);
