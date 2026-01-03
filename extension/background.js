import { decideExecution } from "./agent/decision.js";

// remember last execution attempt (for escalation context)
let lastExecutionContext = null;

/* ---------------- RUN AGENT (extension executor) ---------------- */

chrome.runtime.onMessage.addListener(async (msg) => {
  if (msg.type !== "RUN_AGENT") return;

  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  // inject detectors
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["content/detectors.js"]
  });

  // run detector inside page
  const [{ result: constraints }] =
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => window.detectConstraints()
    });

  console.log("Constraints detected:", constraints);

  const mode = decideExecution(constraints);
  console.log("Execution mode:", mode);

  if (mode === "EXTENSION") {
    console.log("→ Trusted browser execution");

    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content/executor.js"]
    });

    console.log("Executor script injected");
  }

  if (mode === "PLAYWRIGHT") {
    console.log("→ Playwright executor (stub)");
  }

  if (mode === "MANUAL") {
    console.log("→ Manual / fallback (stub)");
  }
});


/* ---------------- EXECUTION RESULT → SUMMARY PANEL ---------------- */

chrome.runtime.onMessage.addListener(async (msg, sender) => {
  if (msg.type !== "EXECUTION_RESULT") return;

  console.log("Executor outcome:", msg);

  // persist context for escalation
  lastExecutionContext = {
    outcome: msg.outcome,
    signals: msg.signals,
    button: msg.button,
    mode: msg.mode,
    tabId: sender?.tab?.id
  };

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

  // inject UI script
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content/summaryPanel.js"]
  });

  // render panel
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (data) => window.AutoSupplyUI?.renderPanel(data),
    args: [msg]
  });

  console.log("Summary panel displayed");
});


/* ---------------- USER CLICKED → ESCALATE ---------------- */

chrome.runtime.onMessage.addListener(async (msg) => {
  if (msg.type !== "USER_REQUEST_ESCALATION") return;

  console.log("User requested escalation", lastExecutionContext);

  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  if (!tab?.id || !tab?.url) {
    console.warn("No active tab — cannot escalate");
    return;
  }

  // show “Escalating…” state immediately
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      window.AutoSupplyUI?.renderPanel({
        outcome: "ESCALATING",
        mode: "PLAYWRIGHT",
        button: "add to cart"
      });
    }
  });

  // ⭐ send job to local Express Playwright runner
  let result;

  try {
    result = await fetch("http://localhost:5050/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: tab.url,
        intent: "add_to_cart",
        lastExecution: lastExecutionContext
      })
    }).then(r => r.json());
  } catch (err) {
    console.warn("Playwright escalation failed:", err);
    result = {
      outcome: "STILL_BLOCKED",
      mode: "PLAYWRIGHT",
      error: "runner_unreachable"
    };
  }

  console.log("Playwright result:", result);

  // show final result in panel
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (data) => window.AutoSupplyUI?.renderPanel(data),
    args: [result]
  });
});
