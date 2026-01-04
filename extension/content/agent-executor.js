// Agent Executor - Handles live browser actions for AI agent search
(() => {
    console.log("🤖 AutoSupply Agent Executor active");

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    // ========== Search Result Extraction ==========

    const extractGoogleResults = () => {
        const results = [];

        // Google search result selectors
        const resultElements = document.querySelectorAll('div.g, div[data-hveid]');

        resultElements.forEach((el, index) => {
            if (index >= 10) return; // Limit to first 10

            const linkEl = el.querySelector('a[href^="http"]');
            const titleEl = el.querySelector('h3');
            const snippetEl = el.querySelector('div[data-sncf], div.VwiC3b, span.aCOpRe');

            if (linkEl && titleEl) {
                const url = linkEl.href;
                // Skip Google's own pages
                if (url.includes('google.com/search') || url.includes('accounts.google')) return;

                results.push({
                    title: titleEl.innerText?.trim() || '',
                    url: url,
                    snippet: snippetEl?.innerText?.trim() || '',
                    site: new URL(url).hostname.replace('www.', '')
                });
            }
        });

        console.log(`📊 Extracted ${results.length} search results`);
        return results;
    };

    // ========== Product Page Actions ==========

    const extractPageContent = () => {
        // Get a clean version of page content for LLM analysis
        const body = document.body.cloneNode(true);

        // Remove scripts, styles, etc.
        body.querySelectorAll('script, style, noscript, iframe').forEach(el => el.remove());

        // Get text content
        const text = body.innerText?.substring(0, 5000) || '';

        // Also get key elements
        const buttons = [...document.querySelectorAll('button, input[type="submit"], a.btn, [class*="add-to-cart"], [class*="buy"]')]
            .slice(0, 10)
            .map(el => ({
                tag: el.tagName,
                text: el.innerText?.trim().substring(0, 50),
                id: el.id,
                class: el.className?.toString().substring(0, 100)
            }));

        const inputs = [...document.querySelectorAll('input[type="number"], select, input[name*="qty"], input[name*="quantity"]')]
            .slice(0, 5)
            .map(el => ({
                tag: el.tagName,
                type: el.type,
                name: el.name,
                id: el.id,
                value: el.value
            }));

        return {
            url: location.href,
            title: document.title,
            textContent: text,
            buttons,
            inputs
        };
    };

    const executeAction = async (action) => {
        console.log(`🎯 Executing action: ${action.action}`);

        try {
            switch (action.action) {
                case 'SET_QTY': {
                    const input = document.querySelector(action.selector);
                    if (input) {
                        input.value = action.value;
                        input.dispatchEvent(new Event('change', { bubbles: true }));
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                        console.log(`✅ Set quantity to ${action.value}`);
                        return { success: true, message: `Set quantity to ${action.value}` };
                    }
                    return { success: false, message: 'Quantity input not found' };
                }

                case 'CLICK_ADD': {
                    // Try the LLM's selector first
                    let button = action.selector ? document.querySelector(action.selector) : null;

                    // Fallback to common patterns
                    if (!button) {
                        const selectors = [
                            '[id*="add-to-cart"]',
                            '[id*="add_to_cart"]',
                            '[class*="add-to-cart"]',
                            '[class*="add_to_cart"]',
                            'button[name*="add"]',
                            '[data-action="add-to-cart"]'
                        ];

                        for (const sel of selectors) {
                            button = document.querySelector(sel);
                            if (button) break;
                        }
                    }

                    // Last resort: find by text content
                    if (!button) {
                        const buttons = [...document.querySelectorAll('button, a, [role="button"]')];
                        button = buttons.find(b => {
                            const text = b.innerText?.toLowerCase() || '';
                            return text.includes('add to cart') || text.includes('add to bag') || text.includes('buy now');
                        });
                    }

                    if (button) {
                        button.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        await sleep(500);
                        button.click();
                        console.log(`✅ Clicked add to cart button`);
                        return { success: true, message: 'Clicked add to cart' };
                    }
                    return { success: false, message: 'Add to cart button not found' };
                }

                case 'GO_CART': {
                    const cartLink = document.querySelector(action.selector) ||
                        document.querySelector('a[href*="/cart"]') ||
                        document.querySelector('[class*="cart-link"]') ||
                        document.querySelector('[aria-label*="cart" i]');

                    if (cartLink) {
                        cartLink.click();
                        console.log(`✅ Navigating to cart`);
                        return { success: true, message: 'Navigating to cart' };
                    }

                    // Try direct navigation as fallback
                    if (action.value) {
                        window.location.href = action.value;
                        return { success: true, message: 'Navigating to cart URL' };
                    }

                    return { success: false, message: 'Cart link not found' };
                }

                case 'EXTRACT_INFO': {
                    const pageContent = extractPageContent();
                    return {
                        success: true,
                        message: 'Extracted page info',
                        pageContent
                    };
                }

                case 'FAIL': {
                    return { success: false, message: action.reason || 'Agent cannot proceed' };
                }

                default:
                    return { success: false, message: `Unknown action: ${action.action}` };
            }
        } catch (e) {
            console.error('❌ Action failed:', e);
            return { success: false, message: e.message };
        }
    };

    // ========== Message Handlers ==========

    // Listen for commands from background script
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (msg.type === 'AGENT_EXTRACT_SEARCH_RESULTS') {
            const results = extractGoogleResults();
            sendResponse({ success: true, results });
            return true;
        }

        if (msg.type === 'AGENT_EXTRACT_PAGE') {
            const pageContent = extractPageContent();
            sendResponse({ success: true, pageContent });
            return true;
        }

        if (msg.type === 'AGENT_EXECUTE_ACTION') {
            executeAction(msg.action).then(result => {
                sendResponse(result);
            });
            return true; // Keep channel open for async response
        }
    });

    // Notify background that agent executor is ready
    try {
        chrome.runtime?.sendMessage({
            type: 'AGENT_EXECUTOR_READY',
            url: location.href
        });
    } catch (_) { }

})();
