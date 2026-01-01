chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.action === 'OPEN_PRODUCT_TABS' && Array.isArray(msg.items)) {
    chrome.windows.getCurrent({}, (win) => {
      if (win?.id) {
        chrome.windows.update(win.id, { focused: true });
      }

      let firstTabId = null;

      msg.items.forEach((item, index) => {
        const url = item.productLink || item.url;
        if (typeof url === 'string' && url.startsWith('http')) {
          chrome.tabs.create(
            {
              url,
              active: index === 0
            },
            (tab) => {
              if (index === 0 && tab?.id) {
                firstTabId = tab.id;
                chrome.tabs.update(tab.id, { active: true });
              }
            }
          );
        }
      });
    });

    sendResponse({ ok: true });
  }

  return true;
});
