(() => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    const setQuantity = async (targetQty, providedSelector = null) => {
        const qty = parseInt(targetQty) || 1;

        const strategies = [
            strategyInputField,
            strategySelectDropdown,
            strategyStepperButtons,
            strategyDataAttributes,
            strategyContentEditable,
            strategyCustomWidgets,
            strategyClickIncrement
        ];

        for (const strategy of strategies) {
            const result = await strategy(qty, providedSelector);
            if (result.success) {
                return result;
            }
        }

        if (qty === 1) {
            return { success: true, method: 'default', message: 'Default quantity is 1' };
        }

        return { success: false, message: 'No quantity control found' };
    };

    const strategyInputField = async (qty, selector) => {
        const selectors = selector ? [selector] : [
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
            'input[name="quantity"]',
            'input[id="qty"]',
            'input[id="quantity"]'
        ];

        for (const sel of selectors) {
            const inputs = document.querySelectorAll(sel);
            for (const input of inputs) {
                if (!input || input.disabled || input.readOnly) continue;

                const currentValue = input.value;

                if (input.max && parseInt(input.max) < qty) {
                    continue;
                }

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

                if (input.value == qty || currentValue != input.value) {
                    return { success: true, method: 'input', element: sel };
                }
            }
        }

        return { success: false };
    };

    const strategySelectDropdown = async (qty, selector) => {
        const selectors = selector ? [selector] : [
            'select[name*="qty"]',
            'select[name*="quantity"]',
            'select[id*="qty"]',
            'select[id*="quantity"]',
            'select[class*="qty"]',
            'select[class*="quantity"]',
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
                    return { success: true, method: 'select-exact', element: sel, value: qty };
                }

                const numericOptions = options
                    .map(o => ({ option: o, num: parseInt(o.value) || parseInt(o.text) }))
                    .filter(({ num }) => !isNaN(num))
                    .sort((a, b) => Math.abs(a.num - qty) - Math.abs(b.num - qty));

                if (numericOptions.length > 0) {
                    const closest = numericOptions[0];
                    select.value = closest.option.value;
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                    select.dispatchEvent(new Event('input', { bubbles: true }));
                    await sleep(200);
                    return { success: true, method: 'select-closest', element: sel, value: closest.num };
                }
            }
        }

        return { success: false };
    };

    const strategyStepperButtons = async (qty, selector) => {
        const plusSelectors = [
            'button[class*="plus"]',
            'button[class*="increase"]',
            'button[class*="increment"]',
            'button[aria-label*="increase" i]',
            'button[aria-label*="plus" i]',
            'button[title*="increase" i]',
            'a[class*="plus"]',
            'span[class*="plus"][role="button"]',
            '[data-action="increase"]',
            '[data-action="plus"]',
            'button:has(svg[class*="plus"])',
            'button:has(span[class*="plus"])'
        ];

        const minusSelectors = [
            'button[class*="minus"]',
            'button[class*="decrease"]',
            'button[class*="decrement"]',
            'button[aria-label*="decrease" i]',
            'button[aria-label*="minus" i]',
            '[data-action="decrease"]',
            '[data-action="minus"]'
        ];

        let plusButton = null;
        let minusButton = null;
        let quantityInput = null;

        for (const sel of plusSelectors) {
            const buttons = document.querySelectorAll(sel);
            for (const btn of buttons) {
                if (!btn || btn.disabled) continue;

                const nearbyInput = btn.parentElement?.querySelector('input[type="number"]') ||
                                  btn.closest('[class*="quantity"]')?.querySelector('input[type="number"]') ||
                                  btn.closest('[class*="stepper"]')?.querySelector('input[type="number"]');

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
                return { success: true, method: 'stepper', element: 'plus button', value: qty };
            }
        }

        return { success: false };
    };

    const strategyDataAttributes = async (qty, selector) => {
        const elements = document.querySelectorAll('[data-quantity], [data-qty], [data-product-qty]');

        for (const el of elements) {
            if (el.disabled) continue;

            if (el.tagName === 'INPUT') {
                el.value = qty;
                el.setAttribute('data-quantity', qty);
                el.setAttribute('data-qty', qty);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                await sleep(200);
                return { success: true, method: 'data-attribute', element: el.tagName };
            }
        }

        return { success: false };
    };

    const strategyContentEditable = async (qty, selector) => {
        const editables = document.querySelectorAll('[contenteditable="true"]');

        for (const el of editables) {
            const text = el.innerText?.toLowerCase() || '';
            if (!text.includes('qty') && !text.includes('quantity')) continue;

            const hasNumber = /\d+/.test(el.innerText);
            if (!hasNumber) continue;

            el.focus();
            el.innerText = qty;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.blur();
            await sleep(200);

            if (el.innerText.includes(String(qty))) {
                return { success: true, method: 'contenteditable', element: 'contenteditable' };
            }
        }

        return { success: false };
    };

    const strategyCustomWidgets = async (qty, selector) => {
        const customInputs = document.querySelectorAll('[role="spinbutton"], [role="textbox"]');

        for (const el of customInputs) {
            const ariaLabel = (el.getAttribute('aria-label') || '').toLowerCase();
            if (!ariaLabel.includes('qty') && !ariaLabel.includes('quantity')) continue;

            el.focus();
            el.setAttribute('aria-valuenow', qty);
            el.innerText = qty;
            if (el.value !== undefined) {
                el.value = qty;
            }

            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.blur();
            await sleep(200);

            const currentValue = el.getAttribute('aria-valuenow') || el.value || el.innerText;
            if (parseInt(currentValue) === qty) {
                return { success: true, method: 'custom-widget', element: el.getAttribute('role') };
            }
        }

        return { success: false };
    };

    const strategyClickIncrement = async (qty, selector) => {
        const quantityTexts = [...document.querySelectorAll('*')].filter(el => {
            const text = el.innerText?.toLowerCase() || '';
            return text.includes('quantity') && text.length < 50;
        });

        for (const container of quantityTexts) {
            const clickableElements = container.querySelectorAll('button, a, span[role="button"], [onclick]');
            const plusEl = [...clickableElements].find(el => {
                const txt = el.innerText?.trim() || '';
                return txt === '+' || txt === '＋' || txt.toLowerCase().includes('add more');
            });

            if (plusEl) {
                for (let i = 1; i < qty && i < 30; i++) {
                    plusEl.click();
                    await sleep(200);
                }
                return { success: true, method: 'click-increment', element: 'increment button' };
            }
        }

        return { success: false };
    };

    window.AutoSupplyQuantitySetter = { setQuantity };
})();
