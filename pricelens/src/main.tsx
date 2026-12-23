import React from 'react';
import ReactDOM from 'react-dom/client';
import 'dayjs/locale/zh-cn'; // antd DatePicker 周/月/季面板的 weekStart(周一)与 ISO 周号依赖 dayjs 语言包
import './assets/fonts/fonts.css';
import './index.css';
import { applyPersistedDataPack } from './data/bootstrap';
import { selfHealReload } from './components/chunkSelfHeal';

// 旧构建标签页拉不到新构建 chunk 时（vite:preloadError = modulepreload / 动态 import 的
// 依赖预载失败），与 Config.lazyAdmin 同一套自愈：整页刷新落在当前 URL（sessionStorage
// 守卫 10 秒最多自动一次，防死循环）。preventDefault 阻止 vite 把错误继续抛给控制台。
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    selfHealReload();
  });
}

// 两段式启动（2026-11-14 数据包机制）：先把持久化的导入数据置换进数据层，
// 再动态 import App——App 树全部模块（含各模块级数据缓存 Map）都在数据就位后
// 才初始化。保序靠的是动态 import 的求值时机（App 是独立 chunk，只在 import()
// 解析后才求值）；离线单文件退役后（2026-11-27）不再是构建期内联。
function activatePagesStyle(): Promise<void> | undefined {
  const css = document.querySelector<HTMLLinkElement>('link[data-boot-style]');
  if (!css) return;
  return new Promise((resolve, reject) => {
    css.onload = () => resolve();
    css.onerror = () => reject(new Error('看板样式暂时无法载入'));
    css.rel = 'stylesheet';
  });
}

async function bootstrap(): Promise<void> {
  try {
    if (import.meta.env.VITE_PAGES_RUNTIME === '1') {
      await Promise.all([applyPersistedDataPack(), activatePagesStyle()]);
    } else {
      await applyPersistedDataPack();
    }
    const { default: App } = await import('./App');
    ReactDOM.createRoot(document.getElementById('root')!).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
  } catch (error) {
    // 动态 import 失败（chunk 加载失败/旧缓存 hash 失配）此前 = unhandled
    // rejection + 永久白屏。给一张最小错误卡（不依赖 App/antd 已加载），
    // 刷新即可重试。（2026-11-16 审视修复）
    console.error('[PriceLens] 启动失败：', error);
    const root = document.getElementById('root');
    const boot = root?.querySelector('.boot');
    const label = boot?.querySelector('.boot-text');
    if (import.meta.env.VITE_PAGES_RUNTIME === '1' && boot && label) {
      boot.setAttribute('data-failed', '');
      label.textContent = '暂时无法载入价格看板，请检查网络后重试。';
      return;
    }
    if (root) {
      root.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:center;min-height:100vh;font-family:system-ui,sans-serif;color:#333">
          <div style="max-width:420px;text-align:center;padding:32px;border:1px solid #e5e5e5;border-radius:8px">
            <div style="font-size:15px;font-weight:600;margin-bottom:8px">应用启动失败</div>
            <div style="font-size:13px;color:#666;line-height:1.6">资源加载出现异常（可能是网络中断，或浏览器缓存了旧版本页面）。请刷新页面重试；若反复出现，请强制刷新（⌘⇧R / Ctrl+F5）后再试。</div>
          </div>
        </div>`;
    }
  }
}

void bootstrap();
