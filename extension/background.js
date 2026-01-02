import { decideExecution } from "./agent/decision.js";

let executionQueue = [];
let currentIndex = 0;

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.runtime.onMessage.addListener(async (msg) => {
  if (msg.action === "START_WEB_EXECUTION") {
    executionQueue = msg.items || [];
    currentIndex = 0;
    runNextItem();
    return;
  }

  if (msg.type === "EXECUTION_RESULT") {
    handleExecutionResult(msg);
    return;
  }

  if (msg.type === "USER_APPROVED") {
    currentIndex++;
    runNextItem();
    return;
  }

  if (msg.type === "USER_REJECTED") {
    currentIndex++;
    runNextItem();
    return;
  }
});

async function runNextItem() {
  if (currentIndex >= executionQueue.length) {
    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_LOG",
      payload: { text: "All Web Items Processed" }
    });
    return;
  }

  const item = executionQueue[currentIndex];

  chrome.runtime.sendMessage({
    type: "SIDE_PANEL_LOG",
    payload: {
      text: `Opening Vendor ${currentIndex + 1}/${executionQueue.length}`
    }
  });

  const tab = await chrome.tabs.create({
    url: item.productLink,
    active: true
  });

  await waitForTabLoad(tab.id);
  await runAgentOnTab(tab.id);
}

async function runAgentOnTab(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content/detectors.js"]
  });

  const [{ result: constraints }] =
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => window.detectConstraints()
    });

  const mode = decideExecution(constraints);

  chrome.runtime.sendMessage({
    type: "SIDE_PANEL_LOG",
    payload: { text: `Execution Mode: ${mode}` }
  });

  if (mode === "EXTENSION") {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/executor.js"]
    });
  }

  if (mode === "PLAYWRIGHT" || mode === "MANUAL") {
    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_DECISION_REQUIRED",
      payload: { reason: mode }
    });
  }
}

function handleExecutionResult(msg) {
  chrome.runtime.sendMessage({
    type: "SIDE_PANEL_LOG",
    payload: { text: `Result: ${msg.outcome}` }
  });

  if (msg.outcome === "SUCCESS") {
    currentIndex++;
    runNextItem();
    return;
  }

  chrome.runtime.sendMessage({
    type: "SIDE_PANEL_DECISION_REQUIRED",
    payload: { outcome: msg.outcome }
  });
}

function waitForTabLoad(tabId) {
  return new Promise(resolve => {
    const listener = (id, info) => {
      if (id === tabId && info.status === "complete") {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}
