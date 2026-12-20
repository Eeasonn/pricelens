// PriceAgent 侧栏网页预览助手 - MV3 Service Worker
// 仅对已注册的 PriceAgent 标签页的 sub_frame 生效（tabIds 隔离）；关闭标签页或跳离原站点后自动撤销规则。

const RULE_OFFSET = 10000;
const TAB_KEY_PREFIX = 'pl_tab:';

const ruleIdForTab = (tabId) => RULE_OFFSET + tabId;
const tabStorageKey = (tabId) => `${TAB_KEY_PREFIX}${tabId}`;

const STRIP_HEADERS = [
  { header: 'x-frame-options', operation: 'remove' },
  { header: 'content-security-policy', operation: 'remove' },
  { header: 'content-security-policy-report-only', operation: 'remove' },
  { header: 'cross-origin-embedder-policy', operation: 'remove' },
  { header: 'cross-origin-opener-policy', operation: 'remove' },
  { header: 'cross-origin-resource-policy', operation: 'remove' },
];

async function enableTab(tabId, origin) {
  if (typeof tabId !== 'number' || tabId < 0) return false;
  const ruleId = ruleIdForTab(tabId);
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: [
      {
        id: ruleId,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          responseHeaders: STRIP_HEADERS,
        },
        condition: {
          tabIds: [tabId],
          resourceTypes: ['sub_frame'],
        },
      },
    ],
  });
  await chrome.storage.session.set({ [tabStorageKey(tabId)]: origin || '' });
  return true;
}

async function disableTab(tabId) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  const ruleId = ruleIdForTab(tabId);
  try {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] });
  } catch {
    // ignore cleanup error
  }
  try {
    await chrome.storage.session.remove(tabStorageKey(tabId));
  } catch {
    // ignore cleanup error
  }
}

async function getRegisteredOrigin(tabId) {
  if (typeof tabId !== 'number' || tabId < 0) return null;
  const key = tabStorageKey(tabId);
  const data = await chrome.storage.session.get(key);
  return typeof data[key] === 'string' ? data[key] : null;
}

function isHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  const tabId = sender.tab?.id;

  if (msg.type === 'PRICELENS_REGISTER_TAB') {
    (async () => {
      try {
        const origin = typeof msg.origin === 'string' ? msg.origin : '';
        await enableTab(tabId, origin);
        sendResponse({
          ok: true,
          version: chrome.runtime.getManifest().version,
          tabId,
        });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'PRICELENS_FRAME_URL') {
    (async () => {
      try {
        if (typeof tabId !== 'number' || !sender.frameId) {
          sendResponse({ active: false });
          return;
        }
        const registeredOrigin = await getRegisteredOrigin(tabId);
        if (registeredOrigin === null) {
          sendResponse({ active: false });
          return;
        }
        const url = typeof msg.url === 'string' ? msg.url : '';
        const title = typeof msg.title === 'string' ? msg.title : '';
        if (isHttpUrl(url)) {
          try {
            const parsed = new URL(url);
            if (!registeredOrigin || parsed.origin !== registeredOrigin) {
              await chrome.tabs.sendMessage(
                tabId,
                { type: 'PRICELENS_EMBED_NAV', source: 'iframe', url, title },
                { frameId: 0 },
              );
            }
          } catch {
            // top frame might be navigating; ignore
          }
        }
        sendResponse({ active: true });
      } catch {
        sendResponse({ active: false });
      }
    })();
    return true;
  }

  return false;
});

// 标签页关闭时立即移除对应的会话规则
chrome.tabs.onRemoved.addListener((tabId) => {
  void disableTab(tabId);
});

// 1) 若已注册标签页导航离开 PriceAgent 原站点，自动撤销其规则；
// 2) 若联动右窗（openerTabId 为已注册的 PriceAgent 标签页）跳转了商品页，自动回传链接供一键填入。
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo.url && changeInfo.status !== 'complete') return;

  void (async () => {
    // 检查本标签页是否离开原 PriceAgent 站点
    const registeredOrigin = await getRegisteredOrigin(tabId);
    if (registeredOrigin !== null && changeInfo.url) {
      try {
        const nextOrigin = new URL(changeInfo.url).origin;
        if (registeredOrigin && nextOrigin !== registeredOrigin) {
          await disableTab(tabId);
        }
      } catch {
        await disableTab(tabId);
      }
      return;
    }

    // 检查是否为 PriceAgent 打开的联动右窗
    const openerId = tab?.openerTabId;
    if (typeof openerId !== 'number' || openerId === tabId) return;
    const openerOrigin = await getRegisteredOrigin(openerId);
    if (openerOrigin === null) return;

    const currentUrl = changeInfo.url || tab.url || '';
    if (!isHttpUrl(currentUrl)) return;
    try {
      if (openerOrigin && new URL(currentUrl).origin === openerOrigin) return;
      await chrome.tabs.sendMessage(
        openerId,
        {
          type: 'PRICELENS_EMBED_NAV',
          source: 'companion',
          url: currentUrl,
          title: tab.title || '',
        },
        { frameId: 0 },
      );
    } catch {
      // opener tab closed or busy
    }
  })();
});
