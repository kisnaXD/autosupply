const runBtn = document.getElementById('run-btn');
const btnYes = document.getElementById('btn-yes');
const btnNo = document.getElementById('btn-no');
const sendBtn = document.getElementById('send-btn');
const userInput = document.getElementById('user-input');
const decisionArea = document.getElementById('decision-area');
const quickButtons = document.getElementById('quick-buttons');
const messagesEl = document.getElementById('messages');
const statusEl = document.getElementById('status');
const welcomeEl = document.getElementById('welcome');
const resetBtn = document.getElementById('reset-btn');

const LOG_KEY = 'AUTOSUPPLY_LOGS';
const PHASE_KEY = 'AUTOSUPPLY_PHASE';
const MAX_LOGS = 10;

let phase = 'INIT';
let lastRecommendations = null;
let pendingEmailPoItems = [];
let approvedEmailPoItems = [];
let currentEmailIndex = 0;

function setStatus(t) {
  statusEl.textContent = t;
}

function savePhase(p) {
  phase = p;
  chrome.storage.local.set({ [PHASE_KEY]: p });
  renderControls();
}

function saveLog(html) {
  chrome.storage.local.get(LOG_KEY, d => {
    const logs = d[LOG_KEY] || [];
    logs.push(html);
    chrome.storage.local.set({ [LOG_KEY]: logs.slice(-MAX_LOGS) });
  });
}

function log(text) {
  const html = `<div>> ${text}</div>`;
  messagesEl.insertAdjacentHTML('beforeend', html);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  saveLog(html);
}

function logHTML(html) {
  messagesEl.insertAdjacentHTML('beforeend', html);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  saveLog(html);
}

function restoreLogs() {
  chrome.storage.local.get([LOG_KEY, PHASE_KEY], d => {
    (d[LOG_KEY] || []).forEach(h => messagesEl.insertAdjacentHTML('beforeend', h));
    phase = d[PHASE_KEY] || 'INIT';
    renderControls();
  });
}

function renderControls() {
  decisionArea.style.display = 'none';
  runBtn.style.display = 'none';

  if (phase === 'INIT') {
    runBtn.style.display = 'block';
    return;
  }

  if (phase === 'GLOBAL' || phase === 'EMAIL') {
    decisionArea.style.display = 'block';
    quickButtons.style.display = 'block';
    return;
  }

  if (phase === 'IDLE') {
    decisionArea.style.display = 'block';
    quickButtons.style.display = 'none';
  }
}

function renderTable(r) {
  let h = `<table><tr>
    <th>SKU</th><th>Name</th><th>Stock</th><th>Min</th><th>Qty</th><th>Urgency</th>
  </tr>`;
  r.recommendations.forEach(i => {
    h += `<tr>
      <td>${i.sku}</td>
      <td>${i.name}</td>
      <td>${i.currentStock}</td>
      <td>${i.minStock}</td>
      <td>${i.recommendedQty}</td>
      <td>${i.urgency}</td>
    </tr>`;
  });
  return h + `</table>`;
}

runBtn.onclick = async () => {
  runBtn.style.display = 'none';
  welcomeEl.style.display = 'none';
  setStatus('Analyzing');
  log('Detecting Google Sheets');

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab.url.includes('docs.google.com/spreadsheets')) throw '';

    log('Running inventory + reorder analysis');

    const r = await fetch('http://localhost:3001/run-procurement', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spreadsheetUrl: tab.url })
    });

    const data = await r.json();
    lastRecommendations = data.recommendations;

    log('Analysis complete');
    logHTML(renderTable(lastRecommendations));
    log('Do you want to proceed with these reorders?');

    setStatus('Awaiting confirmation');
    savePhase('GLOBAL');

  } catch {
    log('Analysis failed');
    savePhase('INIT');
    setStatus('Idle');
  }
};

btnYes.onclick = async () => {
  if (phase === 'GLOBAL') {
    log('User approved reorder execution');
    setStatus('Executing');

    const r = await fetch('http://localhost:3001/execute-reorders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recommendations: lastRecommendations })
    });

    const data = await r.json();
    pendingEmailPoItems = data.results || [];
    approvedEmailPoItems = [];
    currentEmailIndex = 0;

    if (pendingEmailPoItems.length > 0) {
      log(`EMAIL purchase orders detected: ${pendingEmailPoItems.length}`);
      savePhase('EMAIL');
      showNextEmail();
    } else {
      openProductLinks();
    }
  }

  else if (phase === 'EMAIL') {
    approvedEmailPoItems.push(pendingEmailPoItems[currentEmailIndex]);
    log(`Email approved: ${pendingEmailPoItems[currentEmailIndex].sku}`);
    currentEmailIndex++;
    showNextEmail();
  }
};

btnNo.onclick = () => {
  if (phase === 'GLOBAL') {
    log('User cancelled reorder execution');
    savePhase('IDLE');
    setStatus('Idle');
  }

  else if (phase === 'EMAIL') {
    log(`Email skipped: ${pendingEmailPoItems[currentEmailIndex].sku}`);
    currentEmailIndex++;
    showNextEmail();
  }
};

function showNextEmail() {
  if (currentEmailIndex >= pendingEmailPoItems.length) {
    finalizeEmails();
    return;
  }

  const i = pendingEmailPoItems[currentEmailIndex];
  log(`Send this email purchase order? (${currentEmailIndex + 1}/${pendingEmailPoItems.length})`);
  logHTML(`<div>${i.emailBody}</div>`);
}

async function finalizeEmails() {
  if (approvedEmailPoItems.length) {
    log(`Sending ${approvedEmailPoItems.length} approved emails`);
    await fetch('http://localhost:3001/send-email-po', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvals: approvedEmailPoItems })
    });
  }
  openProductLinks();
}

function openProductLinks() {
  const items = lastRecommendations.recommendations.filter(
    r => r.orderType !== 'EMAIL_PO' && r.productLink
  );

  if (items.length) {
    log(`Opening ${items.length} vendor tabs`);
    chrome.runtime.sendMessage({ action: 'START_WEB_EXECUTION', items });
  }

  savePhase('IDLE');
  setStatus('Idle');
}

function hardResetPopup() {
  chrome.storage.local.remove([LOG_KEY, PHASE_KEY], () => {
    messagesEl.innerHTML = '';
    welcomeEl.style.display = 'block';

    phase = 'INIT';
    decisionArea.style.display = 'none';
    runBtn.style.display = 'block';

    statusEl.textContent = 'Ready';
  });
}

resetBtn.onclick = () => {
  hardResetPopup();
};


sendBtn.onclick = () => {
  const t = userInput.value.trim();
  if (!t) return;
  log(`User input: ${t}`);
  userInput.value = '';
};

restoreLogs();
