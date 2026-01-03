const runBtn = document.getElementById("run-btn");
const btnYes = document.getElementById("btn-yes");
const btnNo = document.getElementById("btn-no");
const sendBtn = document.getElementById("send-btn");
const resetBtn = document.getElementById("reset-btn");
const userInput = document.getElementById("user-input");
const decisionArea = document.getElementById("decision-area");
const messagesEl = document.getElementById("messages");
const welcomeEl = document.getElementById("welcome");

const LOG_KEY = "AUTOSUPPLY_LOGS";
const PHASE_KEY = "AUTOSUPPLY_PHASE";

let phase = "INIT";
let lastRecommendations = null;
let pendingEmailPoItems = [];
let approvedEmailPoItems = [];
let currentEmailIndex = 0;
let fullInventory = null;

function setDecisionLabels(mode) {
  if (mode === "ESCALATION") {
    btnYes.textContent = "Escalate";
    btnNo.textContent = "Dismiss";
  } else {
    btnYes.textContent = "Yes";
    btnNo.textContent = "No";
  }
}


function log(text, status = "success", sender = "system") {
  const div = document.createElement("div");
  div.textContent = sender === "user" ? `${text}` : `> ${text}`;

  if (sender === "user") {
    div.className = "log-user";
  } else {
    div.className = status === "error" ? "log-error" : "log-success";
  }

  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;

  chrome.storage.local.get(LOG_KEY, d => {
    const logs = d[LOG_KEY] || [];
    logs.push(div.outerHTML);
    chrome.storage.local.set({ [LOG_KEY]: logs.slice(-10) });
  });
}


function logHTML(html) {
  const div = document.createElement("div");
  div.innerHTML = html;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;

  chrome.storage.local.get(LOG_KEY, d => {
    const logs = d[LOG_KEY] || [];
    logs.push(div.outerHTML);
    chrome.storage.local.set({ [LOG_KEY]: logs.slice(-10) });
  });
}

function renderTable(recs) {
  let html = `<table>
    <tr>
      <th>SKU</th>
      <th>Name</th>
      <th>Current</th>
      <th>Min</th>
      <th>Qty</th>
      <th>Urgency</th>
    </tr>`;
  recs.forEach(r => {
    html += `<tr>
      <td>${r.sku}</td>
      <td>${r.name}</td>
      <td>${r.currentStock}</td>
      <td>${r.minStock}</td>
      <td>${r.recommendedQty}</td>
      <td>${r.urgency}</td>
    </tr>`;
  });
  return html + `</table>`;
}

function render() {
  runBtn.style.display = phase === "INIT" ? "block" : "none";

  decisionArea.style.display =
    phase === "GLOBAL" || phase === "EMAIL" || phase === "DECISION" || phase === "IDLE"
      ? "block"
      : "none";

  btnYes.style.display = phase === "IDLE" ? "none" : "block";
  btnNo.style.display = phase === "IDLE" ? "none" : "block";

  if (phase === "DECISION") {
    setDecisionLabels("ESCALATION");
  } else {
    setDecisionLabels("NORMAL");
  }
}


function savePhase(p) {
  phase = p;
  chrome.storage.local.set({ [PHASE_KEY]: p });
  render();
}

function restore() {
  chrome.storage.local.get([LOG_KEY, PHASE_KEY], d => {
    (d[LOG_KEY] || []).forEach(h => {
      const div = document.createElement("div");
      div.innerHTML = h;
      messagesEl.appendChild(div);
    });
    phase = d[PHASE_KEY] || "INIT";
    render();
  });
}

runBtn.onclick = async () => {
  welcomeEl.style.display = "none";
  log("Detecting Google Sheet");
  

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab.url.includes("docs.google.com/spreadsheets")) {
    log("Not a Google Sheet");
    return;
  }

  log("Running Inventory Analysis");

  const res = await fetch("http://localhost:3001/run-procurement", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ spreadsheetUrl: tab.url })
  });

  const data = await res.json();
  lastRecommendations = data.recommendations;
  fullInventory = data.inventory;

  log("Analysis Complete");
  logHTML(renderTable(lastRecommendations.recommendations));
  log("Approve Reorder Suggestions?");
  savePhase("GLOBAL");
};

btnYes.onclick = async () => {
  if (phase === "GLOBAL") {
    log("Reorders approved");

    const res = await fetch("http://localhost:3001/execute-reorders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recommendations: lastRecommendations })
    });

    const data = await res.json();
    pendingEmailPoItems = data.results || [];
    approvedEmailPoItems = [];
    currentEmailIndex = 0;

    if (pendingEmailPoItems.length) {
      log("Email purchase orders detected");
      savePhase("EMAIL");
      showNextEmail();
    } else {
      startWebExecution();
    }
  }

  else if (phase === "EMAIL") {
    approvedEmailPoItems.push(pendingEmailPoItems[currentEmailIndex]);
    currentEmailIndex++;
    showNextEmail();
  }

  else if (phase === "DECISION") {
    log("Escalation approved");
    chrome.runtime.sendMessage({ type: "USER_APPROVED" });
    savePhase("IDLE");
  }
};

btnNo.onclick = () => {
  if (phase === "GLOBAL") {
    log("Reorder cancelled", "error");
    savePhase("IDLE");
  }

  else if (phase === "EMAIL") {
    currentEmailIndex++;
    showNextEmail();
  }

  else if (phase === "DECISION") {
    log("Dismissed execution issue", "error");
    chrome.runtime.sendMessage({ type: "USER_REJECTED" });
    savePhase("IDLE");
  }
};

function showNextEmail() {
  if (currentEmailIndex >= pendingEmailPoItems.length) {
    log("Sending Approved Emails");

    fetch("http://localhost:3001/send-email-po", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approvals: approvedEmailPoItems })
    });

    startWebExecution();
    return;
  }

  const item = pendingEmailPoItems[currentEmailIndex];
  log("Send This Email?");
  logHTML(`<pre>${item.emailBody}</pre>`);
}

function startWebExecution() {
  const webItems = lastRecommendations.recommendations.filter(
    r => r.orderType !== "EMAIL_PO" && r.productLink
  );

  if (webItems.length) {
    log(`Starting Web Procurement For ${webItems.length} Items`);
    chrome.runtime.sendMessage({
      action: "START_WEB_EXECUTION",
      items: webItems
    });
  } else {
    log("No Web Procurement Required");
  }

  savePhase("IDLE");
}

sendBtn.onclick = async () => {
  const question = userInput.value.trim();
  if (!question) return;

  log(question, "success", "user");
  userInput.value = "";

  if (phase !== "IDLE" || !fullInventory) return;

  log("Analyzing inventory…");

  const res = await fetch("http://localhost:3001/inventory-chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question,
      inventory: fullInventory
    })
  });

  const data = await res.json();

  if (!data.success) {
    log("Failed to answer inventory question", "error");
    return;
  }

  log(data.answer);
};



resetBtn.onclick = () => {
  chrome.storage.local.clear();
  messagesEl.innerHTML = "";
  welcomeEl.style.display = "block";
  savePhase("INIT");
};

chrome.runtime.onMessage.addListener(msg => {
  if (msg.type === "SIDE_PANEL_LOG") {
    log(msg.payload.text);
  }

  if (msg.type === "SIDE_PANEL_DECISION_REQUIRED") {
    log("Action Unclear. Proceed Anyway?");
    savePhase("DECISION");
  }
});

restore();
