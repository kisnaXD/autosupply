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

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type !== "EXECUTION_RESULT") return;

  console.log("Executor outcome:", msg);

  switch (msg.outcome) {

    case "SUCCESS":
      console.log("→ Task complete (no escalation needed)");
      // (Later: show user summary panel)
      break;

    case "NO_UI_CHANGE":
      console.log("→ Switching to MANUAL mode (ambiguous result)");
      // (Later: surface UI prompt — “Review / Retry via Playwright?”)
      break;

    case "LOGIN_REQUIRED":
    case "BLOCKED":
      console.log("→ Delegating to Playwright executor (stub)");
      // (Step‑3: launch Playwright bridge here)
      break;
  }
});
chrome.runtime.onMessage.addListener(async (msg, sender) => {
  if (msg.type !== "EXECUTION_RESULT") return;

  let tabId = sender?.tab?.id;

if (!tabId) {
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });
  tabId = tab?.id;
}

if (!tabId) {
  console.warn("No tabId available for summary panel injection");
  return;
}

  // inject UI script if not already present
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content/summaryPanel.js"]
  });

  // call renderPanel() inside the page
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (data) => {
      window.AutoSupplyUI?.renderPanel(data);
    },
    args: [msg]
  });

  console.log("Summary panel displayed:", msg);
});
