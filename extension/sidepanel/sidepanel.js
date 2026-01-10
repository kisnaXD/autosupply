// Suppress errors from showing in Chrome's error panel
window.onerror = () => true;
window.onunhandledrejection = (e) => { e.preventDefault(); return true; };

const runBtn = document.getElementById("run-btn");
const resumeBtn = document.getElementById("resume-btn");
const statsBtn = document.getElementById("stats-btn");
const btnYes = document.getElementById("btn-yes");
const btnNo = document.getElementById("btn-no");
const sendBtn = document.getElementById("send-btn");
const resetBtn = document.getElementById("reset-btn");
const userInput = document.getElementById("user-input");
const decisionArea = document.getElementById("decision-area");
const messagesEl = document.getElementById("messages");
const welcomeEl = document.getElementById("welcome");

// Onboarding elements
const onboardingEl = document.getElementById("onboarding");
const mainAppEl = document.getElementById("main-app");
const onboardingForm = document.getElementById("onboarding-form");

const LOG_KEY = "AUTOSUPPLY_LOGS";
const PHASE_KEY = "AUTOSUPPLY_PHASE";
const TASKS_KEY = "AUTOSUPPLY_TASKS";
const COMPANY_INFO_KEY = "AUTOSUPPLY_COMPANY_INFO";

let phase = "INIT";
let lastRecommendations = null;
let pendingEmailPoItems = [];
let approvedEmailPoItems = [];
let currentEmailIndex = 0;
let fullInventory = null;
let currentTaskId = null;

// ========== Task Persistence Functions ==========

let isTaskActive = false; // Track if a task is currently running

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

  // Filter tasks from the last 24 hours only
  const oneDayAgo = Date.now() - (24 * 60 * 60 * 1000);
  const recentTasks = taskList.filter(t => t.timestamp > oneDayAgo);

  if (recentTasks.length === 0) return null;

  // Sort by timestamp descending and get latest
  recentTasks.sort((a, b) => b.timestamp - a.timestamp);
  return recentTasks[0];
}

async function updateTaskProgress(taskId, updates) {
  const tasks = await loadAllTasks();
  if (tasks[taskId]) {
    tasks[taskId] = { ...tasks[taskId], ...updates, timestamp: Date.now() };
    await chrome.storage.local.set({ [TASKS_KEY]: tasks });
  }
}

async function cleanOldTasks() {
  // Remove tasks older than 7 days
  const tasks = await loadAllTasks();
  const sevenDaysAgo = Date.now() - (7 * 24 * 60 * 60 * 1000);
  const cleanedTasks = {};

  for (const [id, task] of Object.entries(tasks)) {
    if (task.timestamp > sevenDaysAgo) {
      cleanedTasks[id] = task;
    }
  }

  await chrome.storage.local.set({ [TASKS_KEY]: cleanedTasks });
}

async function checkForResumableTask() {
  // Don't show resume if task is active
  if (isTaskActive) {
    resumeBtn.style.display = 'none';
    resumeBtn.disabled = true;
    return null;
  }

  const latestTask = await loadLatestTask();
  if (latestTask && latestTask.status === 'in_progress') {
    const completed = latestTask.completedItems?.length || 0;
    const total = latestTask.queue?.length || 0;
    const remaining = total - completed;

    // Format time since task was saved
    const timeSince = Date.now() - latestTask.timestamp;
    const minutesAgo = Math.floor(timeSince / 60000);
    const timeLabel = minutesAgo < 60 ? `${minutesAgo}m ago` : `${Math.floor(minutesAgo / 60)}h ago`;

    resumeBtn.textContent = `Resume Task (${remaining} remaining) - ${timeLabel}`;
    resumeBtn.style.display = 'block';
    resumeBtn.disabled = false;
    return latestTask;
  }
  resumeBtn.style.display = 'none';
  return null;
}

// Resume button click handler
resumeBtn.onclick = async () => {
  if (isTaskActive) {
    log("A task is already running", "error");
    return;
  }

  const task = await loadLatestTask();
  if (!task || task.status !== 'in_progress') {
    log("No resumable task found", "error");
    resumeBtn.style.display = 'none';
    return;
  }

  const completed = task.completedItems?.length || 0;
  const remainingItems = task.queue?.slice(completed) || [];

  if (remainingItems.length === 0) {
    log("Task already completed");
    await updateTaskProgress(task.id, { status: 'completed' });
    resumeBtn.style.display = 'none';
    return;
  }

  log(`Resuming task ${task.id}: ${remainingItems.length} items remaining`);

  // Mark task as active
  isTaskActive = true;
  resumeBtn.disabled = true;
  resumeBtn.style.display = 'none';
  currentTaskId = task.id;

  // Start execution with remaining items
  chrome.runtime.sendMessage({
    action: "START_WEB_EXECUTION",
    items: remainingItems,
    taskId: task.id,
    isResume: true
  });

  savePhase("IDLE");
};

// Set task active state
function setTaskActive(active) {
  isTaskActive = active;
  if (active) {
    resumeBtn.disabled = true;
    resumeBtn.style.display = 'none';
  } else {
    checkForResumableTask();
  }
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

  setTimeout(() => {
    messagesEl.scrollTo({
      top: messagesEl.scrollHeight,
      behavior: 'smooth'
    });
  }, 100);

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

  setTimeout(() => {
    messagesEl.scrollTo({
      top: messagesEl.scrollHeight,
      behavior: 'smooth'
    });
  }, 100);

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
  fullInventory = data.rawInventory || data.inventory;

  if (!lastRecommendations || !lastRecommendations.recommendations) {
    log("No recommendations received", "error");
    savePhase("IDLE");
    return;
  }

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

async function showNextEmail() {
  if (currentEmailIndex >= pendingEmailPoItems.length) {
    if (approvedEmailPoItems.length > 0) {
      log(`📧 Sending ${approvedEmailPoItems.length} Approved Email(s)`);

      // Get company info from storage to include in PO
      const result = await chrome.storage.local.get(COMPANY_INFO_KEY);
      const companyInfo = result[COMPANY_INFO_KEY] || {};

      fetch("http://localhost:3001/send-email-po", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          approvals: approvedEmailPoItems,
          companyInfo: companyInfo
        })
      });
    } else {
      log("No emails approved");
    }

    startWebExecution();
    return;
  }

  const item = pendingEmailPoItems[currentEmailIndex];
  log("Send This Email?");
  logHTML(`<div class="email-preview"><pre>${item.emailBody}</pre></div>`);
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

    // Mark task as active and disable resume
    setTaskActive(true);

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
    const { text, orders } = msg.payload;

    log(text);

    console.log('Orders received:', orders);

    if (orders && orders.length > 0) {
      // Calculate summary stats
      const successCount = orders.filter(o => o.status === 'SUCCESS').length;
      const manualCount = orders.filter(o => o.status === 'MANUAL').length;
      const skippedCount = orders.filter(o => o.status === 'SKIPPED').length;
      const failedCount = orders.filter(o => o.status === 'FAILED').length;

      const summaryHeader = `
        <div class="order-summary-header">
          📦 Order Summary - ${orders.length} ${orders.length === 1 ? 'item' : 'items'}
          <div class="summary-stats">
            ${successCount > 0 ? `<span class="stat-success">✅ ${successCount}</span>` : ''}
            ${manualCount > 0 ? `<span class="stat-manual">🖐️ ${manualCount}</span>` : ''}
            ${skippedCount > 0 ? `<span class="stat-skipped">⏭️ ${skippedCount}</span>` : ''}
            ${failedCount > 0 ? `<span class="stat-failed">❌ ${failedCount}</span>` : ''}
          </div>
        </div>`;
      logHTML(summaryHeader);

      let tableHtml = `
        <table class="order-summary-table">
          <tr>
            <th>Product</th>
            <th>Site</th>
            <th>Qty</th>
            <th>Status</th>
            <th>Action</th>
          </tr>
      `;

      orders.forEach((order, index) => {
        const siteName = order.site || 'Unknown';
        const productName = order.itemName || 'Product';
        const sku = order.sku ? `<span class="order-sku">${order.sku}</span>` : '';
        const qty = order.quantity || 1;
        const orderUrl = order.url || '#';
        const status = order.status || 'SUCCESS';

        // Status badge styling
        const statusBadges = {
          'SUCCESS': { class: 'status-success', icon: '✅', label: 'Added' },
          'FAILED': { class: 'status-failed', icon: '❌', label: 'Failed' },
          'MANUAL': { class: 'status-manual', icon: '🖐️', label: 'Manual' },
          'SKIPPED': { class: 'status-skipped', icon: '⏭️', label: 'Skipped' },
          'EMAIL': { class: 'status-email', icon: '📧', label: 'Email' }
        };

        const badge = statusBadges[status] || statusBadges['SUCCESS'];

        // Link text based on status
        const linkText = status === 'SUCCESS' ? 'View Cart' :
          status === 'MANUAL' ? 'Go to Site' :
            status === 'SKIPPED' ? '—' : 'Retry';
        const linkHtml = status !== 'SKIPPED' && orderUrl !== '#'
          ? `<a href="${orderUrl}" target="_blank">${linkText}</a>`
          : `<span class="no-link">—</span>`;

        tableHtml += `
          <tr class="order-row ${badge.class}">
            <td>
              <div class="product-info">
                <span class="product-name">${productName}</span>
                ${sku}
              </div>
            </td>
            <td class="site-name">${siteName}</td>
            <td class="qty-cell">${qty}</td>
            <td><span class="status-badge ${badge.class}">${badge.icon} ${badge.label}</span></td>
            <td class="action-cell">${linkHtml}</td>
          </tr>
        `;
      });

      tableHtml += `</table>`;
      logHTML(tableHtml);
    } else {
      log("No orders were processed.");
    }

    log(`📋 Review your shopping carts and complete checkout when ready.`);

    // Mark task as complete
    setTaskActive(false);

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
        <button class="agent-btn" style="background: linear-gradient(135deg, #1a3a5c, #143d2b); color: #7dffb3; border: 1px solid rgba(125,255,179,0.2);" data-action="agent-search-more">
          🔍 Search More
        </button>
        <button class="agent-btn handle-it" data-action="agent-cancel">
          Cancel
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

    const existingStatus = document.querySelector('.agent-status');
    if (existingStatus) existingStatus.remove();

    log(`❌ Search failed: ${reason}`, "error");
    log(`Moving to next item...`);
    savePhase("IDLE");
  }

  if (msg.type === "SIDE_PANEL_AGENT_EXECUTION_FAILED") {
    const { reason, site, url, item } = msg.payload;

    const existingStatus = document.querySelector('.agent-status');
    if (existingStatus) existingStatus.remove();

    log(`⚠️ Failed to add to cart on ${site}`, "error");
    log(reason);

    const buttonsHtml = `
      <div class="agent-buttons vertical">
        <button class="agent-btn" style="background: linear-gradient(135deg, #2a2a35, #1a1a25); color: #d6d6db; border: 1px solid #3a3a45;"
          data-action="agent-handle-manually">
          I'll Handle It Myself
        </button>
        <button class="agent-btn" style="background: linear-gradient(135deg, #1a3a5c, #143d2b); color: #7dffb3; border: 1px solid rgba(125,255,179,0.2);"
          data-action="agent-try-another">
          🔍 Try Another Website
        </button>
      </div>
    `;

    logHTML(buttonsHtml);
    savePhase("AGENT_EXECUTION_FAILED");
  }

  if (msg.type === "SIDE_PANEL_SET_QTY_FAILED") {
    const { item, url, site, reason } = msg.payload;

    const existingStatus = document.querySelector('.agent-status');
    if (existingStatus) existingStatus.remove();

    log(`⚠️ Could not set quantity on ${site}`, "error");
    log(reason);

    const buttonsHtml = `
      <div class="agent-buttons vertical">
        <button class="agent-btn" style="background: linear-gradient(135deg, #2a2a35, #1a1a25); color: #d6d6db; border: 1px solid #3a3a45;"
          data-action="set-qty-handle">
          I'll Handle It Myself
        </button>
        <button class="agent-btn" style="background: linear-gradient(135deg, #1a3a5c, #143d2b); color: #7dffb3; border: 1px solid rgba(125,255,179,0.2);"
          data-action="set-qty-another">
          🔍 Choose Another Website
        </button>
      </div>
    `;

    logHTML(buttonsHtml);
    savePhase("SET_QTY_CHOICE");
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

    case 'set-qty-handle':
      chrome.runtime.sendMessage({ type: "SET_QTY_HANDLE_MANUALLY" });
      log("You'll handle quantity setting manually");
      savePhase("IDLE");
      break;

    case 'set-qty-another':
      chrome.runtime.sendMessage({ type: "SET_QTY_CHOOSE_ANOTHER" });
      log("🔍 Searching for another website...");
      savePhase("SEARCHING");
      break;

    case 'agent-handle-manually':
      chrome.runtime.sendMessage({ type: "AGENT_HANDLE_MANUALLY" });
      log("You'll handle this manually");
      savePhase("IDLE");
      break;

    case 'agent-try-another':
      chrome.runtime.sendMessage({ type: "AGENT_TRY_ANOTHER" });
      log("🔍 Searching for another website...");
      savePhase("SEARCHING");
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

// ========== Onboarding Logic ==========

async function checkOnboarding() {
  const result = await chrome.storage.local.get(COMPANY_INFO_KEY);
  const companyInfo = result[COMPANY_INFO_KEY];

  if (companyInfo && companyInfo.name) {
    // Company info exists - show main app
    showMainApp();
  } else {
    // First time - show onboarding
    showOnboarding();
  }
}

function showOnboarding() {
  if (onboardingEl) onboardingEl.classList.remove('hidden');
  if (mainAppEl) mainAppEl.style.display = 'none';
}

function showMainApp() {
  if (onboardingEl) onboardingEl.classList.add('hidden');
  if (mainAppEl) mainAppEl.style.display = 'flex';
}

// Handle onboarding form submission
if (onboardingForm) {
  onboardingForm.addEventListener('submit', async (e) => {
    e.preventDefault();

    const companyName = document.getElementById('company-name').value.trim();
    const companyAddress = document.getElementById('company-address').value.trim();
    const companyCity = document.getElementById('company-city').value.trim();
    const companyPhone = document.getElementById('company-phone').value.trim();

    if (!companyName || !companyAddress || !companyCity || !companyPhone) {
      return;
    }

    const companyInfo = {
      name: companyName,
      address: companyAddress,
      city: companyCity,
      phone: companyPhone,
      savedAt: Date.now()
    };

    await chrome.storage.local.set({ [COMPANY_INFO_KEY]: companyInfo });

    // Transition to main app
    showMainApp();
    log("Welcome to AutoSupply!");
  });
}

// Initialize onboarding check
checkOnboarding();

// ========== Stats Dashboard ==========

statsBtn.onclick = async () => {
  let inventoryToUse = fullInventory;

  // If no cached inventory, fetch directly from the sheet
  if (!inventoryToUse || inventoryToUse.length === 0) {
    log("📊 Fetching sheet data for statistics...");

    // Get the current tab URL
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab.url.includes("docs.google.com/spreadsheets")) {
      log("Please open a Google Sheet to view statistics", "error");
      return;
    }

    try {
      const fetchRes = await fetch("http://localhost:3001/fetch-sheet-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ spreadsheetUrl: tab.url })
      });

      const fetchData = await fetchRes.json();
      if (!fetchData.success || !fetchData.inventory) {
        log("Failed to fetch sheet data: " + (fetchData.error || "Unknown error"), "error");
        return;
      }

      inventoryToUse = fetchData.inventory;
      fullInventory = inventoryToUse; // Cache for future use
      log(`Loaded ${inventoryToUse.length} items from sheet`);
    } catch (e) {
      log("Error fetching sheet: " + e.message, "error");
      return;
    }
  }

  log("📊 Loading inventory statistics...");

  try {
    const res = await fetch("http://localhost:3001/inventory-stats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ inventory: inventoryToUse })
    });

    const data = await res.json();

    if (!data.success || !data.stats) {
      log("Failed to load stats", "error");
      return;
    }

    renderStatsDashboard(data.stats);
  } catch (e) {
    log("Error loading stats: " + e.message, "error");
  }
};

function renderStatsDashboard(stats) {
  const formatCurrency = (val) => `₹${val.toLocaleString('en-IN')}`;

  let html = `
    <div class="stats-dashboard">
      <div class="stats-header">
        <h3>📊 Inventory Analytics</h3>
        <button class="stats-close" onclick="this.closest('.stats-dashboard').remove()">✕</button>
      </div>
      
      <div class="stats-summary">
        <div class="stat-card">
          <div class="stat-value">${stats.totalSKUs}</div>
          <div class="stat-label">Total SKUs</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${formatCurrency(stats.totalInventoryValue)}</div>
          <div class="stat-label">Inventory Value</div>
        </div>
        <div class="stat-card">
          <div class="stat-value" style="color: ${stats.criticalItems > 0 ? '#ff8a8a' : '#7dffb3'}">${stats.criticalItems}</div>
          <div class="stat-label">Critical Items</div>
        </div>
        <div class="stat-card">
          <div class="stat-value" style="color: ${stats.lowStockItems > 0 ? '#ffcc00' : '#7dffb3'}">${stats.lowStockItems}</div>
          <div class="stat-label">Low Stock</div>
        </div>
      </div>
  `;

  // Top Revenue Generators
  if (stats.topRevenue?.length > 0) {
    html += `
      <div class="stat-section">
        <div class="stat-section-title">💰 Top Revenue Generators (Daily)</div>
        <div class="stat-list">
          ${stats.topRevenue.map(item => `
            <div class="stat-item">
              <span class="stat-item-name">${item.name || item.sku}</span>
              <span class="stat-item-value">${formatCurrency(item.dailyRevenue.toFixed(0))}/day</span>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  // Top Demand Items
  if (stats.topDemand?.length > 0) {
    html += `
      <div class="stat-section">
        <div class="stat-section-title">📈 Highest Demand</div>
        <div class="stat-list">
          ${stats.topDemand.map(item => `
            <div class="stat-item">
              <span class="stat-item-name">${item.name || item.sku}</span>
              <span class="stat-item-value">${item.avgDailyDemand}/day</span>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  // Days Until Stockout
  if (stats.daysUntilStockout?.length > 0) {
    html += `
      <div class="stat-section">
        <div class="stat-section-title">⚠️ Running Low (Days Until Stockout)</div>
        <div class="stat-list">
          ${stats.daysUntilStockout.map(item => `
            <div class="stat-item">
              <span class="stat-item-name">${item.name || item.sku}</span>
              <span class="stat-item-value ${item.daysLeft < 7 ? 'danger' : 'warning'}">${item.daysLeft} days</span>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  // Below Min Stock
  if (stats.belowMinStock?.length > 0) {
    html += `
      <div class="stat-section">
        <div class="stat-section-title">🔴 Below Minimum Stock</div>
        <div class="stat-list">
          ${stats.belowMinStock.map(item => `
            <div class="stat-item">
              <span class="stat-item-name">${item.name || item.sku}</span>
              <span class="stat-item-value danger">${item.onHand}/${item.minStock}</span>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  html += `</div>`;

  logHTML(html);
}