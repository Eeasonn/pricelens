// PriceAgent 内嵌子框架地址上报脚本（仅在 PriceAgent 已注册标签页的子框架内运行，普通网页立即退出零常驻）
(() => {
  if (window === window.top) return;
  if (!/^https?:$/i.test(window.location.protocol)) return;

  let lastReportedUrl = '';
  let lastReportedTitle = '';
  let pollTimer = null;

  const report = (onFirstReply) => {
    const url = window.location.href;
    const title = document.title || '';
    if (!onFirstReply && url === lastReportedUrl && title === lastReportedTitle) return;
    lastReportedUrl = url;
    lastReportedTitle = title;
    try {
      chrome.runtime.sendMessage(
        { type: 'PRICELENS_FRAME_URL', url, title },
        (resp) => {
          if (chrome.runtime.lastError) {
            stopWatching();
            return;
          }
          if (onFirstReply) {
            onFirstReply(Boolean(resp && resp.active));
          } else if (!resp || !resp.active) {
            stopWatching();
          }
        },
      );
    } catch {
      stopWatching();
    }
  };

  const stopWatching = () => {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    window.removeEventListener('popstate', onRouteEvent);
    window.removeEventListener('hashchange', onRouteEvent);
  };

  const onRouteEvent = () => {
    report();
  };

  // 首次试探：非 PriceAgent 标签页会立即收到 active=false，直接退出不挂任何定时器
  report((active) => {
    if (!active) return;
    window.addEventListener('popstate', onRouteEvent);
    window.addEventListener('hashchange', onRouteEvent);
    pollTimer = window.setInterval(() => {
      report();
    }, 1200);
  });
})();
