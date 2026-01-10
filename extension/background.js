// Suppress errors from Chrome's error panel
self.onerror = () => true;
self.onunhandledrejection = (e) => { e.preventDefault?.(); return true; };

import { decideExecution } from "./agent/decision.js";

let executionQueue = [];
let currentIndex = 0;
let pendingMaxQty = null;
let completedOrders = [];

let agentState = {
  active: false,
  phase: null,
  currentItem: null,
  options: [],
  selectedOption: null,
  retryCount: 0,
  setQtyAttempts: 0,
  maxSetQtyAttempts: 3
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

// Helper to track order outcomes
function trackOrder(status, reason = null) {
  const item = executionQueue[currentIndex];
  if (!item) return;

  const orderInfo = {
    itemName: item.name || 'Unknown Product',
    sku: item.sku || '',
    site: item.productLink ? new URL(item.productLink).hostname.replace('www.', '') : 'Unknown',
    url: item.productLink || '',
    quantity: item.recommendedQty || 1,
    status: status, // SUCCESS, FAILED, MANUAL, SKIPPED
    reason: reason
  };

  completedOrders.push(orderInfo);
  console.log('Order tracked:', orderInfo);
}

// Wrapper to handle async message processing
function handleMessage(msg) {
  if (msg.action === "START_WEB_EXECUTION") {
    executionQueue = msg.items || [];
    currentIndex = 0;
    completedOrders = [];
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
    trackOrder('SKIPPED', 'Quantity limit rejected by user');
    currentIndex++;
    runNextItem();
    return;
  }

  if (msg.type === "ORDER_PLACED") {
    // User confirmed they placed the order - order was already tracked in SUCCESS outcome
    // Trigger cart navigation before moving to next item
    if (currentTabId) {
      chrome.scripting.executeScript({
        target: { tabId: currentTabId },
        func: () => {
          // Robust cart navigation logic
          const navigateToCart = () => {
            console.log('🛒 Attempting robust cart navigation...');

            // Strategy 1: Look for visible cart links/buttons with various selectors
            const cartSelectors = [
              // Direct cart links
              "a[href*='/cart']",
              "a[href*='/shopping-cart']",
              "a[href*='/checkout/cart']",
              "a[href*='/basket']",
              "a[href*='/bag']",
              // Cart buttons/icons
              "[id*='cart'] a",
              "[id*='cart'] button",
              "[class*='cart'] a",
              "[class*='cart'] button",
              "a[id*='cart']",
              "button[id*='cart']",
              // Aria labels
              "a[aria-label*='cart' i]",
              "a[aria-label*='view cart' i]",
              "a[aria-label*='shopping cart' i]",
              "button[aria-label*='cart' i]",
              // View cart buttons (common after add to cart)
              "a:contains('View Cart')",
              "button:contains('View Cart')",
              "a:contains('Go to Cart')",
              "a:contains('Checkout')",
              // Mini-cart view cart links
              "[class*='minicart'] a[href*='cart']",
              "[class*='mini-cart'] a[href*='cart']",
              "[class*='cart-drawer'] a[href*='cart']"
            ];

            const isVisible = el => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && r.bottom > 0;
            };

            for (const selector of cartSelectors) {
              try {
                const elements = [...document.querySelectorAll(selector)].filter(isVisible);
                if (elements.length > 0) {
                  console.log('✅ Found cart element:', selector, elements[0]);
                  elements[0].click();
                  return true;
                }
              } catch (e) {
                // Invalid selector, skip
              }
            }

            // Strategy 2: Search by text content
            const allLinks = [...document.querySelectorAll('a, button')].filter(isVisible);
            const cartKeywords = ['view cart', 'go to cart', 'shopping cart', 'checkout', 'view bag', 'view basket'];

            for (const el of allLinks) {
              const text = el.textContent?.toLowerCase().trim() || '';
              if (cartKeywords.some(kw => text.includes(kw))) {
                console.log('✅ Found cart link by text:', text);
                el.click();
                return true;
              }
            }

            // Strategy 3: Try common cart URLs directly
            const cartUrls = ['/cart', '/checkout/cart', '/shopping-cart', '/basket', '/bag'];
            const currentHost = location.origin;

            for (const path of cartUrls) {
              const testUrl = currentHost + path;
              // We'll just navigate to /cart as a fallback
              console.log('⚠️ No cart button found, navigating to:', currentHost + '/cart');
              location.href = currentHost + '/cart';
              return true;
            }

            return false;
          };

          navigateToCart();
        }
      });
    }

    // Move to next item after allowing time for navigation
    setTimeout(() => {
      currentIndex++;
      runNextItem();
    }, 2000);
    return;
  }

  if (msg.type === "ORDER_SKIP") {
    // User wants to skip this item without placing order
    trackOrder('SKIPPED', 'User chose to skip');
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
    trackOrder('MANUAL', 'User will handle manually');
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

  if (msg.type === "SET_QTY_HANDLE_MANUALLY") {
    console.log("User will handle SET_QTY manually");
    agentState.active = false;

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0] && agentState.currentItem) {
        const orderInfo = {
          itemName: agentState.currentItem.name,
          sku: agentState.currentItem.sku || '',
          site: agentState.selectedOption?.site || new URL(tabs[0].url).hostname.replace('www.', ''),
          url: tabs[0].url,
          quantity: agentState.currentItem.recommendedQty,
          status: 'MANUAL',
          reason: 'User chose to handle manually'
        };

        completedOrders.push(orderInfo);
        console.log('Manual order tracked:', orderInfo);
      }
    });

    currentIndex++;
    runNextItem();
    return;
  }

  if (msg.type === "SET_QTY_CHOOSE_ANOTHER") {
    console.log("User wants to choose another website");

    if (agentState.currentItem) {
      agentState.retryCount++;
      runAgentSearch(agentState.currentItem, true).catch(e => {
        console.error("Agent search error:", e);
        chrome.runtime.sendMessage({
          type: "SIDE_PANEL_AGENT_FAILED",
          payload: { reason: e.message }
        });
        agentState.active = false;
        currentIndex++;
        runNextItem();
      });
    }
    return;
  }

  if (msg.type === "AGENT_HANDLE_MANUALLY") {
    console.log("User will handle agent execution manually");
    agentState.active = false;

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0] && agentState.currentItem) {
        const orderInfo = {
          itemName: agentState.currentItem.name,
          sku: agentState.currentItem.sku || '',
          site: agentState.selectedOption?.site || new URL(tabs[0].url).hostname.replace('www.', ''),
          url: tabs[0].url,
          quantity: agentState.currentItem.recommendedQty,
          status: 'MANUAL',
          reason: 'User chose to handle manually'
        };

        completedOrders.push(orderInfo);
        console.log('Manual order tracked:', orderInfo);
      }
    });

    currentIndex++;
    runNextItem();
    return;
  }

  if (msg.type === "AGENT_TRY_ANOTHER") {
    console.log("User wants to try another website");

    if (agentState.currentItem) {
      agentState.retryCount++;
      runAgentSearch(agentState.currentItem, true).catch(e => {
        console.error("Agent search error:", e);
        chrome.runtime.sendMessage({
          type: "SIDE_PANEL_AGENT_FAILED",
          payload: { reason: e.message }
        });
        agentState.active = false;
        currentIndex++;
        runNextItem();
      });
    }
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
    console.log('All items processed. Sending completion with orders:', completedOrders);

    chrome.runtime.sendMessage({
      type: "SIDE_PANEL_ALL_COMPLETE",
      payload: {
        text: "🎉 All items have been added to carts! Please review your carts and complete checkout.",
        orders: completedOrders
      }
    });
    return;
  }

  const item = executionQueue[currentIndex];

  // Strict validation: only open URLs from the original execution queue
  if (!item.productLink || !item.productLink.startsWith('http')) {
    console.error('❌ Invalid product link, skipping item:', item);
    trackOrder('FAILED', 'Invalid product link from source data');
    currentIndex++;
    runNextItem();
    return;
  }

  console.log(`📦 Opening item ${currentIndex + 1}/${executionQueue.length}`);
  console.log(`   Product: ${item.name}`);
  console.log(`   URL (from source): ${item.productLink}`);
  console.log(`   Quantity: ${item.recommendedQty}`);

  chrome.runtime.sendMessage({
    type: "SIDE_PANEL_LOG",
    payload: {
      text: `Opening Vendor ${currentIndex + 1}/${executionQueue.length}: ${item.name}`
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
    // Track the successful order
    trackOrder('SUCCESS', 'Added to cart successfully');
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
    trackOrder('SUCCESS', `Auto-proceeded with ${msg.quantity} units`);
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

    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;

    const newTab = await chrome.tabs.create({ url: searchUrl, active: true });
    currentTabId = newTab.id;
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
    agentState.setQtyAttempts = 0;

    const newTab = await chrome.tabs.create({ url: option.url, active: true });
    currentTabId = newTab.id;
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
      type: "SIDE_PANEL_AGENT_EXECUTION_FAILED",
      payload: {
        reason: e.message,
        site: option.site || 'unknown',
        url: option.url || '',
        item: agentState.currentItem
      }
    });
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

    const [{ result: actionResult }] = await chrome.scripting.executeScript({
      target: { tabId: currentTabId },
      func: (action) => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));

        const executeAction = async (action) => {
          switch (action.action) {
            case 'SET_QTY': {
              const targetQty = parseInt(action.value) || 1;

              const strategyInputField = async () => {
                const selectors = action.selector ? [action.selector] : [
                  'input[type="number"][name*="qty"]',
                  'input[type="number"][name*="quantity"]',
                  'input[type="number"][id*="qty"]',
                  'input[type="number"][id*="quantity"]',
                  'input[type="number"][class*="qty"]',
                  'input[type="text"][name*="qty"]',
                  'input[type="number"]',
                  'input[name="qty"]',
                  'input[id="qty"]'
                ];

                for (const sel of selectors) {
                  const inputs = document.querySelectorAll(sel);
                  for (const input of inputs) {
                    if (!input || input.disabled || input.readOnly) continue;
                    if (input.max && parseInt(input.max) < targetQty) continue;

                    input.focus();
                    input.select();
                    input.value = '';

                    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                    nativeInputValueSetter.call(input, targetQty);

                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                    input.dispatchEvent(new Event('blur', { bubbles: true }));
                    input.blur();
                    await sleep(300);

                    if (input.value == targetQty) {
                      return { success: true, method: 'input' };
                    }
                  }
                }
                return { success: false };
              };

              const strategySelectDropdown = async () => {
                const selectors = action.selector ? [action.selector] : [
                  'select[name*="qty"]',
                  'select[name*="quantity"]',
                  'select[id*="qty"]',
                  'select[class*="qty"]',
                  'select'
                ];

                for (const sel of selectors) {
                  const selects = document.querySelectorAll(sel);
                  for (const select of selects) {
                    if (!select || select.disabled) continue;

                    const options = [...select.options];
                    if (options.length === 0 || options.length > 50) continue;

                    const hasNumbers = options.some(o => !isNaN(parseInt(o.value)) || !isNaN(parseInt(o.text)));
                    if (!hasNumbers) continue;

                    const exactMatch = options.find(o =>
                      parseInt(o.value) === targetQty ||
                      parseInt(o.text) === targetQty ||
                      o.text.trim() === String(targetQty)
                    );

                    if (exactMatch) {
                      select.value = exactMatch.value;
                      select.dispatchEvent(new Event('change', { bubbles: true }));
                      await sleep(200);
                      return { success: true, method: 'select-exact' };
                    }

                    const numericOptions = options
                      .map(o => ({ option: o, num: parseInt(o.value) || parseInt(o.text) }))
                      .filter(({ num }) => !isNaN(num))
                      .sort((a, b) => Math.abs(a.num - targetQty) - Math.abs(b.num - targetQty));

                    if (numericOptions.length > 0) {
                      const closest = numericOptions[0];
                      select.value = closest.option.value;
                      select.dispatchEvent(new Event('change', { bubbles: true }));
                      await sleep(200);
                      return { success: true, method: 'select-closest' };
                    }
                  }
                }
                return { success: false };
              };

              const strategyStepperButtons = async () => {
                const plusSelectors = [
                  'button[class*="plus"]',
                  'button[class*="increase"]',
                  'button[class*="increment"]',
                  'button[aria-label*="increase" i]',
                  'a[class*="plus"]',
                  '[data-action="increase"]'
                ];

                let plusButton = null;
                let quantityInput = null;

                for (const sel of plusSelectors) {
                  const buttons = document.querySelectorAll(sel);
                  for (const btn of buttons) {
                    if (!btn || btn.disabled) continue;

                    const nearbyInput = btn.parentElement?.querySelector('input[type="number"]') ||
                      btn.closest('[class*="quantity"]')?.querySelector('input[type="number"]');

                    if (nearbyInput) {
                      plusButton = btn;
                      quantityInput = nearbyInput;
                      break;
                    }
                  }
                  if (plusButton) break;
                }

                if (!plusButton) {
                  const textButtons = [...document.querySelectorAll('button, a, span[role="button"]')];
                  plusButton = textButtons.find(b => {
                    const text = b.innerText?.toLowerCase() || '';
                    return (text === '+' || text === '＋') && !b.disabled;
                  });
                }

                if (plusButton && quantityInput) {
                  const currentValue = parseInt(quantityInput.value) || 1;
                  const clicksNeeded = Math.max(0, targetQty - currentValue);

                  for (let i = 0; i < clicksNeeded && i < 50; i++) {
                    plusButton.click();
                    await sleep(150);
                  }

                  await sleep(300);
                  const finalValue = parseInt(quantityInput.value) || currentValue;

                  if (finalValue === targetQty) {
                    return { success: true, method: 'stepper' };
                  }
                }

                return { success: false };
              };

              const strategies = [strategyInputField, strategySelectDropdown, strategyStepperButtons];

              for (const strategy of strategies) {
                const result = await strategy();
                if (result.success) {
                  return { success: true, action: 'SET_QTY', method: result.method };
                }
              }

              if (targetQty === 1) {
                return { success: true, action: 'SET_QTY', method: 'default' };
              }

              return { success: false, reason: 'No quantity control found', action: 'SET_QTY' };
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
      if (currentDecision.action === 'SET_QTY') {
        agentState.setQtyAttempts++;

        if (agentState.setQtyAttempts >= agentState.maxSetQtyAttempts) {
          chrome.runtime.sendMessage({
            type: "SIDE_PANEL_SET_QTY_FAILED",
            payload: {
              item: item,
              url: agentState.selectedOption?.url || '',
              site: agentState.selectedOption?.site || '',
              reason: actionResult?.reason || 'Could not set quantity after 3 attempts'
            }
          });

          agentState.active = false;
          return;
        }

        await new Promise(r => setTimeout(r, 2000));
        continue;
      }

      throw new Error(actionResult?.reason || 'Action failed');
    }

    // Wait for page to update
    await new Promise(r => setTimeout(r, 1500));

    // If we just clicked add to cart, try to go to cart
    if (currentDecision.action === 'CLICK_ADD') {
      await new Promise(r => setTimeout(r, 3500));

      const [{ result: currentUrl }] = await chrome.scripting.executeScript({
        target: { tabId: currentTabId },
        func: () => location.href
      });

      const orderInfo = {
        itemName: item.name,
        site: agentState.selectedOption?.site || 'unknown',
        url: currentUrl || agentState.selectedOption?.url || '',
        quantity: item.recommendedQty
      };

      completedOrders.push(orderInfo);
      console.log('Order added to completedOrders:', orderInfo);
      console.log('Total completedOrders:', completedOrders.length);

      chrome.runtime.sendMessage({
        type: "SIDE_PANEL_AGENT_SUCCESS",
        payload: {
          site: agentState.selectedOption?.site || 'unknown',
          item: item
        }
      });

      agentState.active = false;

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