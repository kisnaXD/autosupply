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
