(() => {
    console.log("🤖 AutoSupply Agent Executor active");

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    const extractGoogleResults = () => {
        const results = [];
        const resultElements = document.querySelectorAll('div.g, div[data-hveid]');

        resultElements.forEach((el, index) => {
            if (index >= 10) return;

            const linkEl = el.querySelector('a[href^="http"]');
            const titleEl = el.querySelector('h3');
            const snippetEl = el.querySelector('div[data-sncf], div.VwiC3b, span.aCOpRe');

            if (linkEl && titleEl) {
                const url = linkEl.href;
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

    const extractPageContent = () => {
        const body = document.body.cloneNode(true);
        body.querySelectorAll('script, style, noscript, iframe').forEach(el => el.remove());
        const text = body.innerText?.substring(0, 5000) || '';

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

    const setQuantityRobust = async (targetQty, providedSelector = null) => {
        const qty = parseInt(targetQty) || 1;

        const strategyInputField = async () => {
            const selectors = providedSelector ? [providedSelector] : [
                'input[type="number"][name*="qty"]',
                'input[type="number"][name*="quantity"]',
                'input[type="number"][id*="qty"]',
                'input[type="number"][id*="quantity"]',
                'input[type="number"][class*="qty"]',
                'input[type="number"][class*="quantity"]',
                'input[type="text"][name*="qty"]',
                'input[type="text"][name*="quantity"]',
                'input[type="number"]',
                'input[name="qty"]',
                'input[id="qty"]'
            ];

            for (const sel of selectors) {
                const inputs = document.querySelectorAll(sel);
                for (const input of inputs) {
                    if (!input || input.disabled || input.readOnly) continue;

                    if (input.max && parseInt(input.max) < qty) continue;

                    input.focus();
                    input.select();
                    input.value = '';

                    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                    nativeInputValueSetter.call(input, qty);

                    const events = [
                        new Event('input', { bubbles: true }),
                        new Event('change', { bubbles: true }),
                        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
                        new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }),
                        new Event('blur', { bubbles: true })
                    ];

                    events.forEach(e => input.dispatchEvent(e));
                    input.blur();
                    await sleep(300);

                    if (input.value == qty) {
                        return { success: true, method: 'input' };
                    }
                }
            }
            return { success: false };
        };

        const strategySelectDropdown = async () => {
            const selectors = providedSelector ? [providedSelector] : [
                'select[name*="qty"]',
                'select[name*="quantity"]',
                'select[id*="qty"]',
                'select[id*="quantity"]',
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
                        parseInt(o.value) === qty ||
                        parseInt(o.text) === qty ||
                        o.text.trim() === String(qty)
                    );

                    if (exactMatch) {
                        select.value = exactMatch.value;
                        select.dispatchEvent(new Event('change', { bubbles: true }));
                        select.dispatchEvent(new Event('input', { bubbles: true }));
                        await sleep(200);
                        return { success: true, method: 'select-exact', value: qty };
                    }

                    const numericOptions = options
                        .map(o => ({ option: o, num: parseInt(o.value) || parseInt(o.text) }))
                        .filter(({ num }) => !isNaN(num))
                        .sort((a, b) => Math.abs(a.num - qty) - Math.abs(b.num - qty));

                    if (numericOptions.length > 0) {
                        const closest = numericOptions[0];
                        select.value = closest.option.value;
                        select.dispatchEvent(new Event('change', { bubbles: true }));
                        await sleep(200);
                        return { success: true, method: 'select-closest', value: closest.num };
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
                'span[class*="plus"][role="button"]',
                '[data-action="increase"]',
                'button:has(svg[class*="plus"])'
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
                const clicksNeeded = Math.max(0, qty - currentValue);

                for (let i = 0; i < clicksNeeded && i < 50; i++) {
                    plusButton.click();
                    await sleep(150);
                }

                await sleep(300);
                const finalValue = parseInt(quantityInput.value) || currentValue;

                if (finalValue === qty) {
                    return { success: true, method: 'stepper', value: qty };
                }
            }

            return { success: false };
        };

        const strategies = [
            strategyInputField,
            strategySelectDropdown,
            strategyStepperButtons
        ];

        for (const strategy of strategies) {
            const result = await strategy();
            if (result.success) {
                return result;
            }
        }

        if (qty === 1) {
            return { success: true, method: 'default', message: 'Default quantity is 1' };
        }

        return { success: false, message: 'No quantity control found' };
    };

    const executeAction = async (action) => {
        console.log(`🎯 Executing action: ${action.action}`);

        try {
            switch (action.action) {
                case 'SET_QTY': {
                    const result = await setQuantityRobust(action.value, action.selector);
                    if (result.success) {
                        console.log(`✅ Set quantity to ${action.value} via ${result.method}`);
                        return { success: true, message: `Set quantity to ${action.value}`, method: result.method };
                    }
                    return { success: false, message: result.message || 'Quantity control not found' };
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
