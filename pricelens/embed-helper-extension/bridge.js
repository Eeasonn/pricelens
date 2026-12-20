// PriceAgent 主页面桥接脚本（仅在检测到 <meta name="pricelens-app" content="1"> 时激活，其余站点零开销）
(() => {
  if (window !== window.top) return;

  const isPriceAgentPage = () =>
    Boolean(document.querySelector('meta[name="pricelens-app"][content="1"]'));

  if (!isPriceAgentPage()) return;

  const announce = (version) => {
    if (!version) return;
    document.documentElement.dataset.pricelensEmbedHelper = version;
    window.dispatchEvent(
      new CustomEvent('pricelens-embed-helper-ready', { detail: { version } }),
    );
  };

  const registerTab = () => {
    try {
      chrome.runtime.sendMessage(
        { type: 'PRICELENS_REGISTER_TAB', origin: window.location.origin },
        (resp) => {
          if (chrome.runtime.lastError) return;
          if (resp && resp.ok && resp.version) {
            announce(String(resp.version));
          }
        },
      );
    } catch {
      // extension reloaded
    }
  };

  // 页面加载时立即注册当前标签页
  registerTab();

  // 响应前端主动探测（防止 React 挂载时序或 Service Worker 唤醒后重连）
  window.addEventListener('pricelens-embed-ping', () => {
    registerTab();
  });

  // 接收后台转发的内嵌 iframe 或联动右窗导航 URL
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'PRICELENS_EMBED_NAV') return;
    if (typeof msg.url !== 'string' || !/^https?:\/\//i.test(msg.url)) return;
    window.dispatchEvent(
      new CustomEvent('pricelens-embed-nav', {
        detail: {
          source: msg.source === 'companion' ? 'companion' : 'iframe',
          url: msg.url,
          title: typeof msg.title === 'string' ? msg.title : '',
        },
      }),
    );
  });
})();
