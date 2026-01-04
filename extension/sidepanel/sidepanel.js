const runBtn = document.getElementById("run-btn");
const resumeBtn = document.getElementById("resume-btn");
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
const TASKS_KEY = "AUTOSUPPLY_TASKS";

let phase = "INIT";
let lastRecommendations = null;
let pendingEmailPoItems = [];
let approvedEmailPoItems = [];
let currentEmailIndex = 0;
let fullInventory = null;
let currentTaskId = null;

// ========== Task Persistence Functions ==========

function generateTaskId() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let i = 0; i < 6; i++) {
    id += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return id;
}

async function saveCurrentTask(taskData) {
  const tasks = await loadAllTasks();
  tasks[taskData.id] = {
    ...taskData,
    timestamp: Date.now()
  };
  await chrome.storage.local.set({ [TASKS_KEY]: tasks });
  console.log('Task saved:', taskData.id);
}

async function loadAllTasks() {
  const result = await chrome.storage.local.get(TASKS_KEY);
  return result[TASKS_KEY] || {};
}

async function loadLatestTask() {
  const tasks = await loadAllTasks();
  const taskList = Object.values(tasks);
  if (taskList.length === 0) return null;

  // Sort by timestamp descending and get latest
  taskList.sort((a, b) => b.timestamp - a.timestamp);
  return taskList[0];
}

async function updateTaskProgress(taskId, updates) {
  const tasks = await loadAllTasks();
  if (tasks[taskId]) {
    tasks[taskId] = { ...tasks[taskId], ...updates, timestamp: Date.now() };
    await chrome.storage.local.set({ [TASKS_KEY]: tasks });
  }
}

async function checkForResumableTask() {
  const latestTask = await loadLatestTask();
  if (latestTask && latestTask.status === 'in_progress') {
    const completed = latestTask.completedItems?.length || 0;
    const total = latestTask.queue?.length || 0;
    resumeBtn.textContent = `Resume (${completed}/${total} done)`;
    resumeBtn.style.display = 'block';
    return latestTask;
  }
  resumeBtn.style.display = 'none';
  return null;
}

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
    phase === "GLOBAL" || phase === "EMAIL" || phase === "DECISION" ||
      phase === "QUANTITY_CONFIRMATION" || phase === "ORDER_PLACEMENT" ||
      phase === "AGENT_CHOICE" || phase === "AGENT_OPTIONS" || phase === "IDLE"
      ? "block"
      : "none";

  // Hide Yes/No buttons in IDLE and agent phases (agent has its own buttons)
  const hideYesNo = phase === "IDLE" || phase === "AGENT_CHOICE" || phase === "AGENT_OPTIONS";
  btnYes.style.display = hideYesNo ? "none" : "block";
  btnNo.style.display = hideYesNo ? "none" : "block";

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

  else if (phase === "QUANTITY_CONFIRMATION") {
    log(`✓ Proceeding with ${quantityConfirmationData.maxQty} units`);
    chrome.runtime.sendMessage({ type: "QUANTITY_APPROVED" });
    savePhase("IDLE");
  }

  else if (phase === "ORDER_PLACEMENT") {
    log(`✓ Order placed successfully`);
    chrome.runtime.sendMessage({ type: "ORDER_PLACED" });
    savePhase("IDLE");
  }
};

btnNo.onclick = () => {
  if (phase === "GLOBAL") {
    log("Reorder cancelled", "error");
    savePhase("IDLE");
  }

  else if (phase === "EMAIL") {
    log("❌ Email Denied", "error");
    currentEmailIndex++;
    showNextEmail();
  }

  else if (phase === "DECISION") {
    log("Dismissed execution issue", "error");
    chrome.runtime.sendMessage({ type: "USER_REJECTED" });
    savePhase("IDLE");
  }

  else if (phase === "QUANTITY_CONFIRMATION") {
    log("Cancelled - skipping item", "error");
    chrome.runtime.sendMessage({ type: "QUANTITY_REJECTED" });
    savePhase("IDLE");
  }

  else if (phase === "ORDER_PLACEMENT") {
    log("Skipping order - moving to next item", "error");
    chrome.runtime.sendMessage({ type: "ORDER_SKIP" });
    savePhase("IDLE");
  }
};

function showNextEmail() {
  if (currentEmailIndex >= pendingEmailPoItems.length) {
    if (approvedEmailPoItems.length > 0) {
      log(`📧 Sending ${approvedEmailPoItems.length} Approved Email(s)`);
      fetch("http://localhost:3001/send-email-po", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvals: approvedEmailPoItems })
      });
    } else {
      log("No emails approved");
    }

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
    // Generate task ID and save task
    currentTaskId = generateTaskId();
    saveCurrentTask({
      id: currentTaskId,
      status: 'in_progress',
      currentIndex: 0,
      queue: webItems,
      completedItems: [],
      failedItems: []
    });

    log(`Starting Web Procurement For ${webItems.length} Items [Task: ${currentTaskId}]`);
    chrome.runtime.sendMessage({
      action: "START_WEB_EXECUTION",
      items: webItems,
      taskId: currentTaskId
    });

    // Hide resume button since we're starting fresh
    resumeBtn.style.display = 'none';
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

let quantityConfirmationData = null;

chrome.runtime.onMessage.addListener(msg => {
  if (msg.type === "SIDE_PANEL_LOG") {
    log(msg.payload.text);
  }

  if (msg.type === "SIDE_PANEL_DECISION_REQUIRED") {
    log("Action Unclear. Proceed Anyway?");
    savePhase("DECISION");
  }

  if (msg.type === "SIDE_PANEL_QUANTITY_CONFIRMATION") {
    quantityConfirmationData = msg.payload;
    log(`⚠️ Quantity Limited: ${msg.payload.reason}`);
    log(`Requested: ${msg.payload.requestedQty} → Maximum: ${msg.payload.maxQty}`);
    log(`Proceed with ${msg.payload.maxQty} units?`);
    setDecisionLabels("QUANTITY");
    btnYes.textContent = `Go ahead with ${msg.payload.maxQty}`;
    btnNo.textContent = "Cancel";
    savePhase("QUANTITY_CONFIRMATION");
  }

  if (msg.type === "SIDE_PANEL_ORDER_PLACEMENT") {
    log(`✅ Item added to cart (Quantity: ${msg.payload.quantity})`);
    log(`📦 Please complete the order on the website`);
    log(`Did you place the order?`);
    btnYes.textContent = "Order Placed";
    btnNo.textContent = "Skip Item";
    savePhase("ORDER_PLACEMENT");
  }

  if (msg.type === "SIDE_PANEL_AUTO_PROCEEDED") {
    log(`✅ Added ${msg.payload.quantity} units to cart (auto-adjusted)`);
    log(`🔄 Navigating to cart, then moving to next item...`);

    // Update task progress
    if (currentTaskId && msg.payload.itemIndex !== undefined) {
      updateTaskProgress(currentTaskId, {
        currentIndex: msg.payload.itemIndex + 1,
        completedItems: [...(window.__completedItems || []), msg.payload.itemIndex]
      });
      window.__completedItems = window.__completedItems || [];
      window.__completedItems.push(msg.payload.itemIndex);
    }
  }

  if (msg.type === "SIDE_PANEL_ALL_COMPLETE") {
    log(msg.payload.text);
    log(`📋 Review your shopping carts and complete checkout when ready.`);

    // Mark task as completed
    if (currentTaskId) {
      updateTaskProgress(currentTaskId, { status: 'completed' });
      currentTaskId = null;
    }

    savePhase("IDLE");
    checkForResumableTask();
  }

  // Task progress update from background
  if (msg.type === "SIDE_PANEL_TASK_PROGRESS") {
    const { taskId, currentIndex, status, completedItem, failedItem } = msg.payload;
    if (taskId) {
      const updates = { currentIndex };
      if (status) updates.status = status;

      updateTaskProgress(taskId, updates);

      if (status === 'completed' || status === 'failed') {
        checkForResumableTask();
      }
    }
  }

  // ========== Agent Message Handlers ==========

  if (msg.type === "SIDE_PANEL_FAILURE_OPTIONS") {
    const { failureType, reason, item, requestedQty, maxQty } = msg.payload;

    log(`⚠️ ${reason}`, "error");

    if (failureType === 'QUANTITY_LIMITED') {
      log(`Requested: ${requestedQty} → Maximum available: ${maxQty}`);
    }

    // Show agent action buttons using data-action for event delegation
    const buttonsHtml = `
      <div class="agent-buttons">
        <button class="agent-btn handle-it" data-action="handle-it">
          I'll Handle It
        </button>
        <button class="agent-btn figure-out" data-action="figure-out">
          🤖 Figure It Out
        </button>
      </div>
    `;

    if (failureType === 'QUANTITY_LIMITED') {
      const remaining = requestedQty - maxQty;
      // Show options for quantity limited
      const qtyButtonsHtml = `
        <div style="margin-bottom: 8px;">
          <button class="agent-btn" style="background: #143d2b; color: #7dffb3; width: 100%;" 
            data-action="proceed-max-qty" data-qty="${maxQty}">
            ✓ Proceed with ${maxQty} units only
          </button>
        </div>
        <div style="margin-bottom: 8px;">
          <button class="agent-btn" style="background: #2a1a4a; color: #b39ddb; width: 100%;" 
            data-action="split-order" data-max="${maxQty}" data-remaining="${remaining}" data-requested="${requestedQty}">
            📦 Split Order: Get ${maxQty} here + search for ${remaining} more elsewhere
          </button>
        </div>
      ` + buttonsHtml;
      logHTML(qtyButtonsHtml);
      window.__pendingMaxQty = maxQty;
      window.__remainingQty = remaining;
      window.__requestedQty = requestedQty;
    } else {
      logHTML(buttonsHtml);
    }

    window.__failedItem = item;
    savePhase("AGENT_CHOICE");
  }

  if (msg.type === "SIDE_PANEL_AGENT_STATUS") {
    const { status, phase } = msg.payload;

    // Remove any existing status indicator
    const existingStatus = document.querySelector('.agent-status');
    if (existingStatus) existingStatus.remove();

    const statusHtml = `
      <div class="agent-status">
        <div class="spinner"></div>
        <span class="status-text">${status}</span>
      </div>
    `;
    logHTML(statusHtml);
  }

  if (msg.type === "SIDE_PANEL_AGENT_OPTIONS") {
    const { options, item } = msg.payload;

    // Remove status indicator
    const existingStatus = document.querySelector('.agent-status');
    if (existingStatus) existingStatus.remove();

    log(`🔍 Found ${options.length} options for "${item.name}"`);

    // Render options table
    let tableHtml = `
      <table class="agent-options-table">
        <tr>
          <th>Site</th>
          <th>Price</th>
          <th>Stock</th>
          <th>Action</th>
        </tr>
    `;

    options.forEach((opt, index) => {
      const stockClass = opt.inStock === 'yes' ? 'in-stock' :
        opt.inStock === 'likely' ? 'low-stock' : '';
      const stockText = opt.inStock === 'yes' ? '✅ In Stock' :
        opt.inStock === 'likely' ? '⚠️ Likely' : '❓ Unknown';

      tableHtml += `
        <tr>
          <td title="${opt.title}">${opt.site}</td>
          <td class="price">${opt.price || '—'}</td>
          <td class="${stockClass}">${stockText}</td>
          <td>
            <button class="proceed-btn" data-action="agent-proceed" data-index="${index}">
              Proceed
            </button>
          </td>
        </tr>
      `;
    });

    tableHtml += `</table>`;

    // Add search more / cancel buttons
    tableHtml += `
      <div class="agent-buttons" style="margin-top: 8px;">
        <button class="agent-btn handle-it" data-action="agent-cancel">
          Cancel
        </button>
        <button class="agent-btn" style="background: #1a1a2e;" data-action="agent-search-more">
          🔍 Search More
        </button>
      </div>
    `;

    logHTML(tableHtml);

    // Store options for later use
    window.__agentOptions = options;
    savePhase("AGENT_OPTIONS");
  }

  if (msg.type === "SIDE_PANEL_AGENT_SUCCESS") {
    const { site, item } = msg.payload;

    // Remove status indicator
    const existingStatus = document.querySelector('.agent-status');
    if (existingStatus) existingStatus.remove();

    log(`🎉 Success! Added "${item.name}" to cart at ${site}`);
    log(`🔄 Moving to next item...`);
    savePhase("IDLE");
  }

  if (msg.type === "SIDE_PANEL_AGENT_FAILED") {
    const { reason } = msg.payload;

    // Remove status indicator
    const existingStatus = document.querySelector('.agent-status');
    if (existingStatus) existingStatus.remove();

    log(`❌ Agent failed: ${reason}`, "error");
    log(`Moving to next item...`);
    savePhase("IDLE");
  }
});

// ========== Event Delegation for Dynamic Buttons ==========
// This handles clicks on dynamically created buttons using data-action attributes

messagesEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;

  const action = btn.dataset.action;
  console.log('Button clicked:', action);

  switch (action) {
    case 'handle-it':
      chrome.runtime.sendMessage({ type: "HANDLE_IT_MYSELF" });
      log("Skipping - you'll handle this manually");
      savePhase("IDLE");
      break;

    case 'figure-out':
      chrome.runtime.sendMessage({ type: "START_AGENT_SEARCH" });
      log("🤖 Starting AI agent search...");
      break;

    case 'proceed-max-qty':
      chrome.runtime.sendMessage({ type: "QUANTITY_APPROVED" });
      log(`✓ Proceeding with ${window.__pendingMaxQty || btn.dataset.qty} units`);
      savePhase("IDLE");
      break;

    case 'split-order':
      const maxQty = parseInt(btn.dataset.max);
      const remaining = parseInt(btn.dataset.remaining);
      chrome.runtime.sendMessage({
        type: "SPLIT_ORDER",
        maxQty: maxQty,
        remainingQty: remaining,
        item: window.__failedItem
      });
      log(`📦 Ordering ${maxQty} here, then searching for ${remaining} more...`);
      break;

    case 'agent-proceed':
      const index = parseInt(btn.dataset.index);
      const option = window.__agentOptions?.[index];
      if (option) {
        chrome.runtime.sendMessage({ type: "AGENT_PROCEED", option });
        log(`🛒 Proceeding with option from ${option.site}...`);
      }
      break;

    case 'agent-search-more':
      chrome.runtime.sendMessage({ type: "AGENT_SEARCH_MORE" });
      log("🔍 Searching for more options...");
      break;

    case 'agent-cancel':
      chrome.runtime.sendMessage({ type: "AGENT_CANCEL" });
      log("Agent search cancelled");
      savePhase("IDLE");
      break;
  }
});

// ========== Resume Button Handler ==========
resumeBtn.onclick = async () => {
  const task = await loadLatestTask();
  if (!task || task.status !== 'in_progress') {
    log("No resumable task found", "error");
    resumeBtn.style.display = 'none';
    return;
  }

  currentTaskId = task.id;
  const remaining = task.queue.slice(task.currentIndex);

  log(`Resuming task ${task.id} - ${remaining.length} items remaining`);

  chrome.runtime.sendMessage({
    action: "START_WEB_EXECUTION",
    items: remaining,
    taskId: task.id,
    resumeFromIndex: task.currentIndex
  });

  resumeBtn.style.display = 'none';
  savePhase("IDLE");
};

// Check for resumable task on load
checkForResumableTask();

restore();