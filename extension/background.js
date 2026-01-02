import { decideExecution } from "./agent/decision.js";

chrome.runtime.onMessage.addListener(async (msg) => {
  if (msg.type !== "RUN_AGENT") return;

  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  // Inject detectors
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["content/detectors.js"]
  });

  // Run detector
  const [{ result: constraints }] =
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => window.detectConstraints()
    });

  console.log("Constraints detected:", constraints);

  // ⭐ Decide execution mode
  const mode = decideExecution(constraints);
  console.log("Execution mode:", mode);

  // ⭐ EXTENSION path → inject executor
  if (mode === "EXTENSION") {
    console.log("→ Trusted browser execution");

    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content/executor.js"]
    });

    console.log("Executor script injected");
  }

  // Stubs for later
  if (mode === "PLAYWRIGHT") {
    console.log("→ Playwright executor (stub)");
  }

  if (mode === "MANUAL") {
    console.log("→ Manual / fallback (stub)");
  }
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
