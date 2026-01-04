import { decideExecution } from "./agent/decision.js";

let executionQueue = [];
let currentIndex = 0;
let pendingMaxQty = null; // Store max qty for quantity-limited items

// ========== Agent State ==========
let agentState = {
  active: false,
  phase: null, // 'SEARCHING', 'ANALYZING', 'EXECUTING'
  currentItem: null,
  options: [],
  selectedOption: null,
  retryCount: 0
};

// ========== Multi-Order State (for split quantity across sites) ==========
let multiOrderState = {
  active: false,
  originalItem: null,
  targetQty: 0,
  fulfilledQty: 0,
  orders: [] // { site, qty, url }
};

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

let currentTabId = null;

// Wrapper to handle async message processing
function handleMessage(msg) {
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

  if (msg.type === "QUANTITY_APPROVED") {
    // User approved the adjusted quantity, continue execution with maxQty
    if (currentTabId && pendingMaxQty) {
      const maxQty = pendingMaxQty;
      pendingMaxQty = null; // Clear it
      chrome.scripting.executeScript({
        target: { tabId: currentTabId },
        func: (qty) => {
          if (window.continueWithAdjustedQuantity) {
            window.continueWithAdjustedQuantity(qty);
          }
        },
        args: [maxQty]
      });
    }
    return;
  }

  if (msg.type === "QUANTITY_REJECTED") {
    // User rejected the adjusted quantity, skip this item
    currentIndex++;
    runNextItem();
    return;
  }

  if (msg.type === "ORDER_PLACED") {
    // User confirmed they placed the order, move to next item
    currentIndex++;
    runNextItem();
    return;
  }

  if (msg.type === "ORDER_SKIP") {
    // User wants to skip this item without placing order
    currentIndex++;
    runNextItem();
    return;
  }

  if (msg.type === "SPLIT_ORDER") {
    // User wants to order max from current site, then search elsewhere for remaining
    console.log("Received SPLIT_ORDER", msg);
    const { maxQty, remainingQty, item } = msg;

    // Initialize multi-order state
    multiOrderState = {
      active: true,
      originalItem: item,
      targetQty: maxQty + remainingQty,
      fulfilledQty: maxQty,
      orders: [{ site: new URL(item.productLink).hostname, qty: maxQty, url: item.productLink }]
    };

    // First, proceed with max qty on current site
    if (currentTabId && pendingMaxQty) {
      chrome.scripting.executeScript({
        target: { tabId: currentTabId },
        func: (qty) => {
          if (window.continueWithAdjustedQuantity) {
            window.continueWithAdjustedQuantity(qty);
          }
        },
        args: [maxQty]
      });
    }

    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_LOG",
      payload: { text: `✓ Ordered ${maxQty} from current site. Searching for ${remainingQty} more...` }
    });

    // After a delay, start agent search for remaining quantity
    setTimeout(async () => {
      // Create a modified item with the remaining quantity
      const searchItem = {
        ...item,
        recommendedQty: remainingQty,
        name: item.name + ` (need ${remainingQty} more)`
      };

      agentState = {
        active: true,
        phase: 'SEARCHING',
        currentItem: searchItem,
        options: [],
        selectedOption: null,
        retryCount: 0
      };

      chrome.runtime.sendMessage({
        type: "SIDE_PANEL_AGENT_STATUS",
        payload: { status: `Searching for ${remainingQty} more units...`, phase: 'SEARCHING' }
      });

      await runAgentSearch(searchItem);
    }, 3000);

    return;
  }

  // ========== Agent Message Handlers ==========

  if (msg.type === "HANDLE_IT_MYSELF") {
    // User wants to handle manually, skip this item
    console.log("Received HANDLE_IT_MYSELF");
    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_LOG",
      payload: { text: "Skipping - you'll handle this manually" }
    });
    currentIndex++;
    runNextItem();
    return;
  }

  if (msg.type === "START_AGENT_SEARCH") {
    // User clicked "Figure it Out"
    console.log("Received START_AGENT_SEARCH");
    const item = executionQueue[currentIndex];
    if (!item) {
      console.log("No current item for agent search");
      return;
    }

    agentState = {
      active: true,
      phase: 'SEARCHING',
      currentItem: item,
      options: [],
      selectedOption: null,
      retryCount: 0
    };

    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_AGENT_STATUS",
      payload: { status: "Generating search queries...", phase: 'SEARCHING' }
    });

    // Call async function
    runAgentSearch(item).catch(e => {
      console.error("Agent search error:", e);
      chrome.runtime.sendMessage({
        type: "SIDE_PANEL_AGENT_FAILED",
        payload: { reason: e.message }
      });
      agentState.active = false;
      // Move to next item after delay
      setTimeout(() => {
        currentIndex++;
        runNextItem();
      }, 2000);
    });
    return;
  }

  if (msg.type === "AGENT_PROCEED") {
    // User selected an option from the table
    console.log("Received AGENT_PROCEED", msg.option);
    const option = msg.option;
    if (!option || !agentState.active) return;

    agentState.selectedOption = option;
    agentState.phase = 'EXECUTING';

    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_AGENT_STATUS",
      payload: { status: `Navigating to ${option.site}...`, phase: 'EXECUTING' }
    });

    // Call async function
    executeAgentOption(option).catch(e => {
      console.error("Agent execution error:", e);
      chrome.runtime.sendMessage({
        type: "SIDE_PANEL_AGENT_FAILED",
        payload: { reason: e.message }
      });
      agentState.active = false;
      // Move to next item after delay
      setTimeout(() => {
        currentIndex++;
        runNextItem();
      }, 2000);
    });
    return;
  }

  if (msg.type === "AGENT_SEARCH_MORE") {
    // User wants more options
    console.log("Received AGENT_SEARCH_MORE");
    if (agentState.active && agentState.currentItem) {
      agentState.retryCount++;
      chrome.runtime.sendMessage({
        type: "SIDE_PANEL_AGENT_STATUS",
        payload: { status: "Searching for more options...", phase: 'SEARCHING' }
      });
      runAgentSearch(agentState.currentItem, true).catch(e => {
        console.error("Agent search more error:", e);
        chrome.runtime.sendMessage({
          type: "SIDE_PANEL_AGENT_FAILED",
          payload: { reason: e.message }
        });
        agentState.active = false;
        setTimeout(() => {
          currentIndex++;
          runNextItem();
        }, 2000);
      });
    }
    return;
  }

  if (msg.type === "AGENT_CANCEL") {
    // User cancelled agent search
    console.log("Received AGENT_CANCEL");
    agentState.active = false;
    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_LOG",
      payload: { text: "Agent search cancelled" }
    });
    currentIndex++;
    runNextItem();
    return;
  }
}

// Message listener - synchronous wrapper
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  console.log("Background received message:", msg.type || msg.action);
  handleMessage(msg);
  // Return false to indicate we're not sending a response
  return false;
});

async function runNextItem() {
  if (currentIndex >= executionQueue.length) {
    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_ALL_COMPLETE",
      payload: { text: "🎉 All items have been added to carts! Please review your carts and complete checkout." }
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

  currentTabId = tab.id; // Store current tab ID for later use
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
    const item = executionQueue[currentIndex];

    // Pass recommendedQty to the page via window global
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (qty) => { window.__autoSupplyQty = qty; },
      args: [item.recommendedQty || 1]
    });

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
    // Show order placement confirmation
    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_ORDER_PLACEMENT",
      payload: {
        quantity: msg.quantity || 1,
        itemIndex: currentIndex
      }
    });
    return;
  }

  if (msg.outcome === "QUANTITY_LIMITED") {
    // Store maxQty for when user approves
    pendingMaxQty = msg.maxQty;

    // Show user confirmation for quantity limit with agent option
    const item = executionQueue[currentIndex];
    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_FAILURE_OPTIONS",
      payload: {
        failureType: 'QUANTITY_LIMITED',
        requestedQty: msg.requestedQty,
        maxQty: msg.maxQty,
        reason: msg.reason,
        item: item
      }
    });
    return;
  }

  if (msg.outcome === "AUTO_PROCEEDED") {
    // Item was added to cart with adjusted quantity, auto-proceed to next
    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_AUTO_PROCEEDED",
      payload: {
        quantity: msg.quantity
      }
    });

    // Wait for cart navigation then move to next item
    setTimeout(() => {
      currentIndex++;
      runNextItem();
    }, 2500);
    return;
  }

  // For any other failure (NO_UI_CHANGE, LOGIN_REQUIRED, etc.)
  const item = executionQueue[currentIndex];
  chrome.runtime.sendMessage({
    type: "SIDE_PANEL_FAILURE_OPTIONS",
    payload: {
      failureType: msg.outcome,
      reason: msg.reason || `Execution failed: ${msg.outcome}`,
      item: item
    }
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

// ========== Agent Search Functions ==========

// Helper for safe API calls with proper error handling
async function callBackendAPI(endpoint, body) {
  const url = `http://localhost:3001${endpoint}`;
  console.log(`Calling API: ${url}`);

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });

    // Check if response is OK
    if (!response.ok) {
      throw new Error(`Server returned ${response.status}: ${response.statusText}`);
    }

    // Check content-type before parsing
    const contentType = response.headers.get("content-type");
    if (!contentType || !contentType.includes("application/json")) {
      const text = await response.text();
      console.error("Non-JSON response:", text.substring(0, 200));
      throw new Error("Server returned non-JSON response. Is the backend running on port 3001?");
    }

    const data = await response.json();
    return data;

  } catch (e) {
    if (e.message.includes("Failed to fetch") || e.message.includes("NetworkError")) {
      throw new Error("Cannot connect to backend. Please ensure the server is running: cd autosupply-backend && node server.js");
    }
    throw e;
  }
}

async function runAgentSearch(item, broaderSearch = false) {
  try {
    // Step 1: Get search queries from backend
    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_AGENT_STATUS",
      payload: { status: "Connecting to AI backend...", phase: 'SEARCHING' }
    });

    const searchData = await callBackendAPI("/agent-search", {
      itemName: item.name,
      sku: item.sku,
      quantity: item.recommendedQty,
      category: broaderSearch ? 'broader search' : null
    });

    if (!searchData.success || !searchData.queries?.length) {
      throw new Error("Failed to generate search queries");
    }

    const query = searchData.queries[broaderSearch ? 1 : 0];

    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_AGENT_STATUS",
      payload: { status: `Searching: "${query}"`, phase: 'SEARCHING' }
    });

    // Step 2: Open Google search in current tab
    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;

    await chrome.tabs.update(currentTabId, { url: searchUrl });
    await waitForTabLoad(currentTabId);

    // Wait longer for Google to fully render results (important!)
    await new Promise(r => setTimeout(r, 2500));

    // Step 3: Inject agent executor and extract results
    await chrome.scripting.executeScript({
      target: { tabId: currentTabId },
      files: ["content/agent-executor.js"]
    });

    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: currentTabId },
      func: () => {
        console.log("🔍 Extracting Google search results...");
        const results = [];

        // Strategy 1: Modern Google result containers
        let resultElements = document.querySelectorAll('div.g:not(.g-blk)');
        console.log(`Strategy 1 (div.g): Found ${resultElements.length} elements`);

        // Strategy 2: Fallback to data attribute containers
        if (resultElements.length === 0) {
          resultElements = document.querySelectorAll('[data-hveid]:not([data-ved]) > div > a[href^="http"]');
          console.log(`Strategy 2 (data-hveid): Found ${resultElements.length} elements`);
        }

        // Strategy 3: Look for any links with h3 nearby
        if (resultElements.length === 0) {
          resultElements = document.querySelectorAll('a[href^="http"] h3');
          console.log(`Strategy 3 (a h3): Found ${resultElements.length} elements`);
        }

        // Process results
        const processedUrls = new Set();

        // For Strategy 1 & 2 - iterate div.g containers
        document.querySelectorAll('div.g, div[data-hveid]').forEach((el, index) => {
          if (results.length >= 10) return;

          const linkEl = el.querySelector('a[href^="http"]');
          const titleEl = el.querySelector('h3');

          if (linkEl && titleEl) {
            const url = linkEl.href;

            // Skip Google's own pages, duplicates, and ads
            if (url.includes('google.com') ||
              url.includes('accounts.google') ||
              url.includes('support.google') ||
              processedUrls.has(url) ||
              el.closest('[data-text-ad]')) {
              return;
            }

            processedUrls.add(url);

            // Get snippet text - try multiple approaches
            const snippetEl = el.querySelector('div[data-sncf]') ||
              el.querySelector('div.VwiC3b') ||
              el.querySelector('span.aCOpRe') ||
              el.querySelector('div[style*="webkit-line-clamp"]') ||
              el.querySelector('div > span:not(:empty)');

            try {
              results.push({
                title: titleEl.innerText?.trim() || '',
                url: url,
                snippet: snippetEl?.innerText?.trim()?.substring(0, 200) || '',
                site: new URL(url).hostname.replace('www.', '')
              });
              console.log(`✓ Found: ${titleEl.innerText?.substring(0, 50)} | ${new URL(url).hostname}`);
            } catch (e) {
              console.log("Skip invalid URL:", url);
            }
          }
        });

        console.log(`📊 Total extracted: ${results.length} results`);
        return results;
      }
    });

    console.log("Search extraction result:", result);

    if (!result || result.length === 0) {
      throw new Error("No search results found - Google may have changed their page structure");
    }

    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_AGENT_STATUS",
      payload: { status: `Found ${result.length} results, analyzing...`, phase: 'ANALYZING' }
    });

    // Step 4: Send to backend for analysis
    const analyzeData = await callBackendAPI("/agent-analyze", {
      searchResults: result,
      itemName: item.name,
      quantity: item.recommendedQty
    });

    if (!analyzeData.success || !analyzeData.options?.length) {
      throw new Error("No suitable products found");
    }

    agentState.options = analyzeData.options;
    agentState.phase = 'SHOWING_OPTIONS';

    // Step 5: Send options to sidepanel
    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_AGENT_OPTIONS",
      payload: {
        options: analyzeData.options,
        item: item
      }
    });

  } catch (e) {
    console.error("Agent search failed:", e);

    if (agentState.retryCount < 2) {
      chrome.runtime.sendMessage({
        type: "SIDE_PANEL_AGENT_STATUS",
        payload: { status: `Search failed, retrying...`, phase: 'SEARCHING' }
      });
      agentState.retryCount++;
      await runAgentSearch(item, true);
    } else {
      chrome.runtime.sendMessage({
        type: "SIDE_PANEL_AGENT_FAILED",
        payload: { reason: e.message }
      });
      agentState.active = false;
    }
  }
}

async function executeAgentOption(option) {
  try {
    // Navigate to the product page
    await chrome.tabs.update(currentTabId, { url: option.url });
    await waitForTabLoad(currentTabId);

    // Wait for page to render
    await new Promise(r => setTimeout(r, 2000));

    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_AGENT_STATUS",
      payload: { status: `On ${option.site}, adding to cart...`, phase: 'EXECUTING' }
    });

    // Inject agent executor
    await chrome.scripting.executeScript({
      target: { tabId: currentTabId },
      files: ["content/agent-executor.js"]
    });

    // Get page content for LLM analysis
    const [{ result: pageData }] = await chrome.scripting.executeScript({
      target: { tabId: currentTabId },
      func: () => {
        const body = document.body.cloneNode(true);
        body.querySelectorAll('script, style, noscript, iframe').forEach(el => el.remove());
        return {
          url: location.href,
          title: document.title,
          textContent: body.innerText?.substring(0, 5000) || ''
        };
      }
    });

    // Ask backend for next action
    const item = agentState.currentItem;
    const decision = await callBackendAPI("/agent-decide", {
      pageContent: pageData.textContent,
      targetQty: item.recommendedQty,
      currentUrl: pageData.url,
      itemName: item.name
    });

    if (!decision.success) {
      throw new Error("Failed to analyze product page");
    }

    // Execute the action sequence
    await executeActionSequence(decision, item);

  } catch (e) {
    console.error("Agent execution failed:", e);
    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_AGENT_FAILED",
      payload: { reason: e.message }
    });
    agentState.active = false;
  }
}

async function executeActionSequence(decision, item) {
  let maxSteps = 5;
  let currentDecision = decision;

  while (maxSteps > 0) {
    maxSteps--;

    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_AGENT_STATUS",
      payload: { status: `Action: ${currentDecision.action}`, phase: 'EXECUTING' }
    });

    // Execute the action
    const [{ result: actionResult }] = await chrome.scripting.executeScript({
      target: { tabId: currentTabId },
      func: (action) => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));

        const executeAction = async (action) => {
          switch (action.action) {
            case 'SET_QTY': {
              const targetQty = parseInt(action.value) || 1;
              console.log('Setting quantity to:', targetQty);

              // Strategy 1: Try input elements (number, text)
              const inputSelectors = [
                action.selector,
                'input[type="number"]',
                'input[name*="qty"]',
                'input[name*="quantity"]',
                'input[id*="qty"]',
                'input[id*="quantity"]',
                'input[type="text"][name*="qty"]'
              ].filter(Boolean);

              for (const sel of inputSelectors) {
                const input = document.querySelector(sel);
                if (input && (input.type === 'number' || input.type === 'text')) {
                  input.focus();
                  input.value = targetQty;
                  input.dispatchEvent(new Event('input', { bubbles: true }));
                  input.dispatchEvent(new Event('change', { bubbles: true }));
                  input.blur();
                  console.log('Set quantity via input:', sel);
                  return { success: true, action: 'SET_QTY' };
                }
              }

              // Strategy 2: Try select dropdowns
              const selectSelectors = [
                'select[name*="qty"]',
                'select[name*="quantity"]',
                'select[id*="qty"]',
                'select[id*="quantity"]',
                'select[class*="qty"]',
                'select[class*="quantity"]',
                'select'
              ];

              for (const sel of selectSelectors) {
                const selects = document.querySelectorAll(sel);
                for (const select of selects) {
                  // Check if this looks like a quantity dropdown
                  const options = [...select.options];
                  const hasNumbers = options.some(o => !isNaN(parseInt(o.value)));

                  if (hasNumbers || options.length <= 20) {
                    // Try exact match first
                    const exactOption = options.find(o => parseInt(o.value) === targetQty || o.text.trim() === String(targetQty));
                    if (exactOption) {
                      select.value = exactOption.value;
                      select.dispatchEvent(new Event('change', { bubbles: true }));
                      console.log('Set quantity via select (exact):', sel);
                      return { success: true, action: 'SET_QTY' };
                    }

                    // Find closest available value
                    const numericOptions = options.filter(o => !isNaN(parseInt(o.value)));
                    if (numericOptions.length > 0) {
                      numericOptions.sort((a, b) => Math.abs(parseInt(a.value) - targetQty) - Math.abs(parseInt(b.value) - targetQty));
                      select.value = numericOptions[0].value;
                      select.dispatchEvent(new Event('change', { bubbles: true }));
                      console.log('Set quantity via select (closest):', sel, 'value:', numericOptions[0].value);
                      return { success: true, action: 'SET_QTY' };
                    }
                  }
                }
              }

              // Strategy 3: Try stepper buttons
              const plusButtons = document.querySelectorAll('[class*="plus"], [class*="increase"], [aria-label*="increase"], button:has(+ input[type="number"])');
              if (plusButtons.length > 0) {
                const plusBtn = plusButtons[0];
                for (let i = 1; i < targetQty; i++) {
                  plusBtn.click();
                  await sleep(100);
                }
                console.log('Set quantity via stepper');
                return { success: true, action: 'SET_QTY' };
              }

              // If we couldn't set quantity but it's 1, just proceed (default is usually 1)
              if (targetQty === 1) {
                console.log('Target qty is 1, proceeding with default');
                return { success: true, action: 'SET_QTY' };
              }

              // Strategy 4: Flag for multi-click add to cart (click add button multiple times)
              console.log('No quantity selector found - will use multi-click add to cart');
              window.__useMultiClickAdd = targetQty;
              return { success: true, action: 'SET_QTY', useMultiClick: targetQty };
            }

            case 'CLICK_ADD': {
              // Check for multi-click mode (when qty selector wasn't found)
              const multiClickQty = window.__useMultiClickAdd || 1;
              window.__useMultiClickAdd = null; // Clear flag

              const selectors = [
                action.selector,
                '[id*="add-to-cart"]',
                '[class*="add-to-cart"]',
                'button[name*="add"]'
              ].filter(Boolean);

              let addBtn = null;

              for (const sel of selectors) {
                const btn = document.querySelector(sel);
                if (btn) {
                  addBtn = btn;
                  break;
                }
              }

              // Text-based fallback
              if (!addBtn) {
                const buttons = [...document.querySelectorAll('button, a, [role="button"]')];
                addBtn = buttons.find(b => {
                  const text = b.innerText?.toLowerCase() || '';
                  return text.includes('add to cart') || text.includes('add to bag') || text.includes('buy now');
                });
              }

              if (addBtn) {
                addBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
                await sleep(500);

                // Click multiple times if needed
                for (let i = 0; i < multiClickQty; i++) {
                  console.log(`Clicking add to cart (${i + 1}/${multiClickQty})`);
                  addBtn.click();
                  if (multiClickQty > 1) {
                    await sleep(800); // Wait for cart to update between clicks
                  }
                }

                return { success: true, action: 'CLICK_ADD', clickedTimes: multiClickQty };
              }

              return { success: false, reason: 'Add to cart button not found' };
            }

            case 'GO_CART': {
              const cartLink = document.querySelector('a[href*="/cart"]') ||
                document.querySelector('[class*="cart-link"]');
              if (cartLink) {
                cartLink.click();
                return { success: true, action: 'GO_CART' };
              }
              return { success: false, reason: 'Cart link not found' };
            }

            case 'FAIL':
              return { success: false, reason: action.reason };

            default:
              return { success: true, action: action.action };
          }
        };

        return executeAction(action);
      },
      args: [currentDecision]
    });

    if (!actionResult?.success) {
      throw new Error(actionResult?.reason || 'Action failed');
    }

    // Wait for page to update
    await new Promise(r => setTimeout(r, 1500));

    // If we just clicked add to cart, try to go to cart
    if (currentDecision.action === 'CLICK_ADD') {
      await new Promise(r => setTimeout(r, 1000));

      // Success! Item added
      chrome.runtime.sendMessage({
        type: "SIDE_PANEL_AGENT_SUCCESS",
        payload: {
          site: agentState.selectedOption?.site || 'unknown',
          item: item
        }
      });

      agentState.active = false;

      // Move to next item after delay
      setTimeout(() => {
        currentIndex++;
        runNextItem();
      }, 2500);

      return;
    }

    // Get next action
    const [{ result: newPageData }] = await chrome.scripting.executeScript({
      target: { tabId: currentTabId },
      func: () => {
        const body = document.body.cloneNode(true);
        body.querySelectorAll('script, style').forEach(el => el.remove());
        return {
          url: location.href,
          textContent: body.innerText?.substring(0, 5000) || ''
        };
      }
    });

    currentDecision = await callBackendAPI("/agent-decide", {
      pageContent: newPageData.textContent,
      targetQty: item.recommendedQty,
      currentUrl: newPageData.url,
      itemName: item.name
    });

    if (currentDecision.action === 'FAIL') {
      throw new Error(currentDecision.reason || 'Agent cannot proceed');
    }
  }

  throw new Error('Max action steps reached');
}