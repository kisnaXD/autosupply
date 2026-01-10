(() => {
  console.log("AutoSupply executor active");

  // ---------- Helpers ----------

  const isVisible = el => {
    const r = el.getBoundingClientRect();
    return r.width > 30 && r.height > 20 && r.bottom > 0;
  };

  const isInNoiseZone = el =>
    el.closest("header, footer, nav, #nav-main, #nav-flyout, .nav-assistant") ||
    el.id?.startsWith("nav-") ||
    el.innerText?.toLowerCase().includes("protection") ||
    el.innerText?.toLowerCase().includes("warranty");

  const getCartBadge = () =>
    document
      .querySelector(
        "#cart, #nav-cart, [id*='cart'], .cart-count, .cart-badge, [class*='cart']"
      )?.innerText?.trim();

  const getButtonState = el =>
    el?.innerText?.toLowerCase().trim();

  const sendOutcome = payload => {
    try {
      chrome.runtime?.sendMessage({
        type: "EXECUTION_RESULT",
        source: "EXECUTOR",
        ...payload
      });
    } catch (_) { }
  };

  // ========== ROBUST QUANTITY SELECTOR DETECTION ==========

  const findQuantitySelector = () => {
    console.log('🔍 Searching for quantity selector...');

    // Strategy 1: Standard input fields with quantity-related attributes (expanded)
    const inputSelectors = [
      // Number inputs with qty/quantity attributes
      "input[type='number'][name*='qty' i]",
      "input[type='number'][name*='quantity' i]",
      "input[type='number'][id*='qty' i]",
      "input[type='number'][id*='quantity' i]",
      "input[type='number'][class*='qty' i]",
      "input[type='number'][class*='quantity' i]",
      // Text inputs that might be quantity
      "input[type='text'][name*='qty' i]",
      "input[type='text'][name*='quantity' i]",
      "input[type='text'][id*='qty' i]",
      "input[type='text'][id*='quantity' i]",
      "input[type='text'][class*='qty' i]",
      "input[type='tel'][name*='qty' i]",
      // Exact name/id matches
      "input[name='qty']",
      "input[id='qty']",
      "input[name='quantity']",
      "input[id='quantity']",
      "input[name='Quantity']",
      "input[id='Quantity']",
      // Data attribute based
      "input[data-qty]",
      "input[data-quantity]",
      "[data-role='quantity'] input",
      "[data-qty-input]",
      "[data-quantity-input]",
      // Common e-commerce patterns
      ".qty input",
      ".quantity input",
      "#qty input",
      "#quantity input",
      ".product-qty input",
      ".cart-qty input",
      ".quantity-input",
      ".qty-input",
      ".input-qty",
      // Platform specific (Shopify, WooCommerce, Magento, etc.)
      ".quantity__input",
      ".product-form__input[name='quantity']",
      "input.qty",
      "input.quantity",
      ".woocommerce input.qty",
      ".single_add_to_cart_button ~ input[type='number']",
      ".quantity .input-text",
      "#product-addtocart-button ~ input",
      // Aria-based
      "input[aria-label*='quantity' i]",
      "input[aria-label*='qty' i]",
      "input[aria-label*='Quantity' i]",
      "input[title*='qty' i]",
      "input[title*='quantity' i]",
      // More generic patterns
      "form input[type='number']",
      ".product-detail input[type='number']",
      ".product-info input[type='number']",
      ".add-to-cart-form input[type='number']"
    ];

    for (const selector of inputSelectors) {
      try {
        const inputs = [...document.querySelectorAll(selector)].filter(isVisible);
        if (inputs.length > 0) {
          console.log(`✅ Found input via: ${selector}`);
          return { type: 'input', element: inputs[0] };
        }
      } catch (e) { /* Invalid selector */ }
    }

    // Strategy 2: Look for input near a label containing "Quantity" or "Qty"
    const labels = [...document.querySelectorAll('label')].filter(isVisible);
    for (const label of labels) {
      const text = label.textContent?.toLowerCase() || '';
      if (text.includes('quantity') || text.includes('qty')) {
        // Try to find associated input
        const forId = label.getAttribute('for');
        if (forId) {
          const input = document.getElementById(forId);
          if (input && isVisible(input)) {
            console.log('✅ Found input via label association');
            return { type: 'input', element: input };
          }
        }
        // Try sibling or child input
        const nearbyInput = label.querySelector('input') ||
          label.nextElementSibling?.querySelector?.('input') ||
          label.parentElement?.querySelector('input');
        if (nearbyInput && isVisible(nearbyInput)) {
          console.log('✅ Found input near quantity label');
          return { type: 'input', element: nearbyInput };
        }
      }
    }

    // Strategy 3: Look for any visible number input near product/cart area
    const allNumberInputs = [...document.querySelectorAll("input[type='number'], input[type='text'][inputmode='numeric']")]
      .filter(isVisible)
      .filter(el => !isInNoiseZone(el))
      .filter(el => {
        // Check if it's likely a quantity field
        const val = parseInt(el.value) || 1;
        const max = parseInt(el.max) || 999;
        const min = parseInt(el.min) || 0;
        // Reasonable quantity range
        return val >= 0 && val <= 100 && (max <= 999 || !el.max) && min >= 0;
      });

    if (allNumberInputs.length > 0) {
      console.log('✅ Found generic number input likely for quantity');
      return { type: 'input', element: allNumberInputs[0] };
    }

    // Strategy 4: Select dropdowns (expanded)
    const selectSelectors = [
      "select[name*='qty' i]",
      "select[name*='quantity' i]",
      "select[id*='qty' i]",
      "select[id*='quantity' i]",
      "select[class*='qty' i]",
      "select[class*='quantity' i]",
      ".qty select",
      ".quantity select",
      "#qty select",
      "#quantity select",
      "select[aria-label*='quantity' i]",
      "select[aria-label*='qty' i]",
      ".product-form select",
      "form[action*='cart'] select"
    ];

    for (const selector of selectSelectors) {
      try {
        const selects = [...document.querySelectorAll(selector)].filter(isVisible);
        if (selects.length > 0) {
          // Verify it looks like a quantity dropdown (has numeric options)
          const options = [...selects[0].options];
          const hasNumbers = options.some(o => !isNaN(parseInt(o.value)) || !isNaN(parseInt(o.text)));
          if (hasNumbers) {
            console.log(`✅ Found select via: ${selector}`);
            return { type: 'select', element: selects[0] };
          }
        }
      } catch (e) { /* Invalid selector */ }
    }

    // Strategy 5: Look for any select with numeric options (1,2,3,4,5...)
    const allSelects = [...document.querySelectorAll('select')]
      .filter(isVisible)
      .filter(el => !isInNoiseZone(el));

    for (const select of allSelects) {
      const options = [...select.options];
      // Check if options are sequential numbers starting from 1
      const numericOpts = options.map(o => parseInt(o.value)).filter(n => !isNaN(n));
      if (numericOpts.length >= 3 && numericOpts.includes(1) && numericOpts.includes(2)) {
        console.log('✅ Found generic select with numeric options');
        return { type: 'select', element: select };
      }
    }

    // Strategy 6: Stepper buttons (+/- buttons) with expanded patterns
    const stepperPatterns = [
      { container: '.qty', plus: '[class*="plus"], [class*="increase"], [class*="inc"], button:last-child', minus: '[class*="minus"], [class*="decrease"], [class*="dec"], button:first-child' },
      { container: '.quantity', plus: '[class*="plus"], [class*="increase"], [class*="inc"]', minus: '[class*="minus"], [class*="decrease"], [class*="dec"]' },
      { container: '[class*="qty"]', plus: '[class*="plus"], [class*="inc"]', minus: '[class*="minus"], [class*="dec"]' },
      { container: '[class*="quantity"]', plus: '.plus, .increase, [data-action="increase"], [data-action="plus"]', minus: '.minus, .decrease, [data-action="decrease"], [data-action="minus"]' },
      { container: '[class*="stepper"]', plus: '[class*="plus"], [class*="up"], button:last-child', minus: '[class*="minus"], [class*="down"], button:first-child' },
      { container: '[class*="counter"]', plus: '[class*="plus"], [class*="add"]', minus: '[class*="minus"], [class*="sub"]' },
      { container: '.product-form', plus: 'button[class*="plus"], button[class*="increase"]', minus: 'button[class*="minus"], button[class*="decrease"]' }
    ];

    for (const pattern of stepperPatterns) {
      try {
        const containers = [...document.querySelectorAll(pattern.container)].filter(isVisible);
        for (const container of containers) {
          const plusBtn = container.querySelector(pattern.plus);
          const minusBtn = container.querySelector(pattern.minus);
          const input = container.querySelector('input');

          if (plusBtn && isVisible(plusBtn)) {
            console.log('✅ Found stepper buttons in container');
            return {
              type: 'stepper',
              plusButton: plusBtn,
              minusButton: minusBtn,
              input: input,
              container: container
            };
          }
        }
      } catch (e) { /* Invalid selector */ }
    }

    // Strategy 7: Look for buttons with + or - text/icon near inputs
    const allButtons = [...document.querySelectorAll('button, [role="button"], .btn')]
      .filter(isVisible)
      .filter(el => !isInNoiseZone(el));

    for (const btn of allButtons) {
      const text = btn.textContent?.trim() || '';
      const ariaLabel = btn.getAttribute('aria-label')?.toLowerCase() || '';
      const hasPlus = text === '+' || text === '＋' || text === 'plus' ||
        ariaLabel.includes('increase') || ariaLabel.includes('add') || ariaLabel.includes('plus') ||
        btn.querySelector('svg[class*="plus"], svg[class*="add"]');

      if (hasPlus) {
        // Look for nearby input
        const parent = btn.parentElement;
        const input = parent?.querySelector('input[type="number"], input[type="text"]');
        const minusBtn = parent?.querySelector('button:not(:last-child)') ||
          [...parent?.querySelectorAll('button') || []].find(b =>
            b.textContent?.trim() === '-' || b.textContent?.trim() === '−');

        if (input || minusBtn) {
          console.log('✅ Found stepper via + button');
          return {
            type: 'stepper',
            plusButton: btn,
            minusButton: minusBtn,
            input: input,
            container: parent
          };
        }
      }
    }

    console.log('❌ No quantity selector found');
    return null;
  };

  // ========== ROBUST QUANTITY SETTING ==========

  const setQuantity = async (selector, targetQty) => {
    if (!selector) return { success: false, adjustedQty: targetQty, method: 'none' };

    console.log(`🔢 Attempting to set quantity to ${targetQty} using ${selector.type}`);

    try {
      if (selector.type === 'input') {
        const input = selector.element;
        const maxQty = parseInt(input.max) || parseInt(input.getAttribute('max')) || parseInt(input.dataset.max) || Infinity;
        const minQty = parseInt(input.min) || parseInt(input.getAttribute('min')) || 1;

        // Check if target exceeds maximum
        if (maxQty < Infinity && targetQty > maxQty) {
          console.warn(`Target ${targetQty} exceeds max ${maxQty}`);
          return { success: false, adjustedQty: maxQty, reason: `Maximum order quantity is ${maxQty}`, method: 'input' };
        }

        const actualQty = Math.max(minQty, Math.min(targetQty, maxQty));

        // Multiple strategies to set the value
        input.focus();
        input.select();

        // Strategy A: Direct value set with React/Vue compatibility
        const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (nativeInputValueSetter) {
          nativeInputValueSetter.call(input, actualQty);
        } else {
          input.value = actualQty;
        }

        // Dispatch all possible events
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' }));
        input.dispatchEvent(new Event('blur', { bubbles: true }));

        await sleep(200);

        // Verify the value was set
        const currentVal = parseInt(input.value) || 1;
        if (currentVal !== actualQty) {
          console.warn(`Value verification failed: expected ${actualQty}, got ${currentVal}`);
          // Try again with keyboard simulation
          input.value = '';
          for (const char of actualQty.toString()) {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: char, bubbles: true }));
            input.value += char;
            input.dispatchEvent(new KeyboardEvent('keyup', { key: char, bubbles: true }));
          }
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }

        console.log(`✅ Set input quantity to ${actualQty}`);
        window.__lastSetQuantity = actualQty;
        return { success: true, adjustedQty: actualQty, method: 'input' };

      } else if (selector.type === 'select') {
        const select = selector.element;
        const options = [...select.options];

        // Try exact match first
        let matchingOption = options.find(opt =>
          parseInt(opt.value) === targetQty ||
          parseInt(opt.text) === targetQty ||
          opt.value === targetQty.toString()
        );

        if (matchingOption) {
          select.value = matchingOption.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
          console.log(`✅ Selected dropdown option: ${matchingOption.text}`);
          return { success: true, adjustedQty: targetQty, method: 'select' };
        }

        // Find maximum available option
        const numericOptions = options
          .map(opt => ({ value: opt.value, num: parseInt(opt.value) || parseInt(opt.text) }))
          .filter(o => !isNaN(o.num))
          .sort((a, b) => b.num - a.num);

        const maxAvailable = numericOptions[0]?.num;

        if (maxAvailable && maxAvailable < targetQty) {
          // Select the maximum available
          const maxOpt = options.find(o => parseInt(o.value) === maxAvailable || parseInt(o.text) === maxAvailable);
          if (maxOpt) {
            select.value = maxOpt.value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
          }
          console.warn(`Max available: ${maxAvailable}`);
          return { success: false, adjustedQty: maxAvailable, reason: `Maximum order quantity is ${maxAvailable}`, method: 'select' };
        }

        return { success: false, adjustedQty: targetQty, method: 'select' };

      } else if (selector.type === 'stepper') {
        // Use stepper buttons to set quantity
        const { plusButton, minusButton, input } = selector;

        // Get current quantity
        let currentQty = 1;
        if (input) {
          currentQty = parseInt(input.value) || 1;
        }

        const clicksNeeded = targetQty - currentQty;

        if (clicksNeeded > 0 && plusButton) {
          console.log(`Clicking + button ${clicksNeeded} times...`);
          for (let i = 0; i < Math.min(clicksNeeded, 50); i++) { // Cap at 50 to avoid infinite
            plusButton.click();
            await sleep(150);

            // Check if we've reached target or a limit
            if (input) {
              const newVal = parseInt(input.value) || 1;
              if (newVal >= targetQty) break;
              if (newVal === currentQty && i > 0) {
                // Value stopped changing - hit a limit
                console.warn(`Stepper stopped at ${newVal}`);
                return { success: false, adjustedQty: newVal, reason: `Maximum order quantity is ${newVal}`, method: 'stepper' };
              }
              currentQty = newVal;
            }
          }

          const finalQty = input ? parseInt(input.value) || targetQty : targetQty;
          console.log(`✅ Set quantity via stepper to ${finalQty}`);
          return { success: true, adjustedQty: finalQty, method: 'stepper' };
        } else if (clicksNeeded < 0 && minusButton) {
          // Need to decrease (rare but possible)
          for (let i = 0; i < Math.abs(clicksNeeded); i++) {
            minusButton.click();
            await sleep(150);
          }
          const finalQty = input ? parseInt(input.value) || 1 : 1;
          return { success: true, adjustedQty: finalQty, method: 'stepper' };
        }

        return { success: true, adjustedQty: currentQty, method: 'stepper' };
      }
    } catch (e) {
      console.warn('Failed to set quantity:', e);
      return { success: false, adjustedQty: targetQty, method: 'error' };
    }

    return { success: false, adjustedQty: targetQty, method: 'unknown' };
  };

  // Helper to check for quantity popup/modal after clicking add to cart
  const checkForQuantityPopup = () => {
    const popupSelectors = [
      "[class*='modal'] input[type='number']",
      "[class*='popup'] input[type='number']",
      "[class*='dialog'] input[type='number']",
      "[class*='overlay'] input[type='number']",
      "[role='dialog'] input[type='number']",
      "[class*='modal'] select",
      "[class*='popup'] select"
    ];

    for (const selector of popupSelectors) {
      try {
        const el = document.querySelector(selector);
        if (el && isVisible(el)) {
          console.log('📦 Found quantity selector in popup!');
          return el.tagName === 'SELECT'
            ? { type: 'select', element: el }
            : { type: 'input', element: el };
        }
      } catch (e) { /* skip */ }
    }
    return null;
  };

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  const findCartLink = () => {
    // Look for cart buttons/links
    const cartSelectors = [
      "a[href*='/cart']",
      "a[href*='/shopping-cart']",
      "a[href*='/checkout']",
      "[id*='cart-link']",
      "[class*='cart-link']",
      "a[aria-label*='cart' i]",
      "button[aria-label*='cart' i]"
    ];

    for (const selector of cartSelectors) {
      const elements = [...document.querySelectorAll(selector)].filter(isVisible);
      if (elements.length > 0) {
        return elements[0];
      }
    }

    return null;
  };

  const navigateToCart = () => {
    // Only try to find and click a cart link/button - no URL fallback
    const cartLink = findCartLink();

    if (cartLink) {
      console.log('Found cart link, clicking:', cartLink);
      cartLink.click();
      return true;
    }

    console.warn('Could not find cart button/link on page - skipping cart navigation');
    return false;
  };

  // ========== NEW: MutationObserver-based error detection ==========
  let errorDetected = false;
  let detectedErrorInfo = null;

  const startErrorMonitoring = () => {
    console.log("🔍 Starting MutationObserver for error detection...");

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        // Check added nodes
        mutation.addedNodes.forEach(node => {
          if (node.nodeType === 1) { // Element node
            checkForErrors(node);
          }
        });

        // Check changed attributes (class changes can reveal errors)
        if (mutation.type === 'attributes') {
          checkForErrors(mutation.target);
        }
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style']
    });

    // Store observer for cleanup
    window.__autoSupplyErrorObserver = observer;

    console.log("✅ Error monitoring active");
  };

  const checkForErrors = (element) => {
    if (errorDetected) return; // Already found an error

    // Check the element itself and all its children
    const elementsToCheck = [element, ...element.querySelectorAll('*')];

    for (const el of elementsToCheck) {
      // Skip if not visible
      if (el.offsetParent === null) continue;

      const id = el.id?.toLowerCase() || '';
      const className = el.className?.toString().toLowerCase() || '';
      const text = el.innerText?.toLowerCase() || '';

      // Specific check for qty-error and mage-error
      const isQtyError = id === 'qty-error' || className.includes('qty-error');
      const isMageError = className.includes('mage-error');
      const isErrorElement =
        className.includes('error') ||
        className.includes('alert') ||
        className.includes('warning') ||
        id.includes('error') ||
        id.includes('alert') ||
        el.getAttribute('role') === 'alert';

      if (isQtyError || isMageError || isErrorElement) {
        // Check if text contains quantity-related error
        const hasQuantityKeyword =
          text.includes('quantity') ||
          text.includes('qty') ||
          text.includes('amount') ||
          text.includes('order');

        const hasLimitKeyword =
          text.includes('maximum') ||
          text.includes('max') ||
          text.includes('limit') ||
          text.includes('exceed') ||
          text.includes('only') ||
          text.includes('available');

        if (hasQuantityKeyword && hasLimitKeyword) {
          console.warn(`🚨 ERROR DETECTED VIA OBSERVER: ${text}`);
          console.warn(`Element ID: ${id}, Class: ${className}`);

          errorDetected = true;

          // Extract max quantity from error text
          const numberMatch = text.match(/(\d+)/);
          const maxQty = numberMatch ? parseInt(numberMatch[1]) : null;

          detectedErrorInfo = {
            text: text,
            maxQty: maxQty,
            element: el
          };

          break;
        }
      }
    }
  };

  const stopErrorMonitoring = () => {
    if (window.__autoSupplyErrorObserver) {
      window.__autoSupplyErrorObserver.disconnect();
      console.log("🛑 Error monitoring stopped");
    }
  };

  // ========== Comprehensive error detection function ==========
  const detectQuantityError = (quantitySelector, targetQty, finalQty) => {
    console.log("🔍 Running comprehensive error detection...");

    // Method 1: Check if MutationObserver detected an error
    if (errorDetected && detectedErrorInfo) {
      console.log("✅ Method 1: MutationObserver detected error");
      return {
        detected: true,
        maxQty: detectedErrorInfo.maxQty || finalQty,
        method: 'MutationObserver',
        text: detectedErrorInfo.text
      };
    }

    // Method 2: Query all error elements on page
    const errorSelectors = [
      '#qty-error',
      '.mage-error',
      '[class*="error"]',
      '[class*="alert"]',
      '[class*="warning"]',
      '[class*="message"]',
      '[class*="notification"]',
      '[role="alert"]',
      '[id*="error"]',
      '[id*="alert"]',
      '.error',
      '.alert',
      '.warning'
    ];

    const errorElements = [];
    for (const selector of errorSelectors) {
      try {
        const elements = document.querySelectorAll(selector);
        errorElements.push(...elements);
      } catch (e) {
        // Skip invalid selectors
      }
    }

    console.log(`Found ${errorElements.length} potential error elements`);

    const visibleErrors = [...new Set(errorElements)] // Remove duplicates
      .filter(el => el.offsetParent !== null) // Only visible
      .map(el => ({
        element: el,
        text: el.innerText?.toLowerCase() || '',
        id: el.id || '',
        className: el.className?.toString() || ''
      }))
      .filter(item => item.text.length > 0);

    console.log(`${visibleErrors.length} visible error messages`);

    for (const error of visibleErrors) {
      const text = error.text;

      const hasQuantityKeyword =
        text.includes('quantity') ||
        text.includes('qty') ||
        text.includes('amount') ||
        text.includes('order');

      const hasLimitKeyword =
        text.includes('maximum') ||
        text.includes('max') ||
        text.includes('limit') ||
        text.includes('exceed') ||
        text.includes('only') ||
        text.includes('available');

      if (hasQuantityKeyword && hasLimitKeyword) {
        const numberMatch = text.match(/(\d+)/);
        const maxQty = numberMatch ? parseInt(numberMatch[1]) : null;

        // CRITICAL: Only trigger if maxQty is LESS than what we're requesting
        if (maxQty && maxQty < targetQty) {
          console.log("✅ Method 2: Found error via querySelector");
          console.log(`Error text: "${text}"`);
          console.log(`Error ID: ${error.id}, Class: ${error.className}`);
          console.log(`Max qty (${maxQty}) < Target qty (${targetQty}) - triggering limit`);

          return {
            detected: true,
            maxQty: maxQty,
            method: 'querySelector',
            text: text
          };
        } else {
          console.log(`Ignoring max qty message: max ${maxQty} >= target ${targetQty}`);
        }
      }
    }

    // Method 3: Check if quantity input was reset
    if (quantitySelector && window.__lastSetQuantity) {
      const currentValue = parseInt(quantitySelector.element.value);
      // Only trigger if the reset value is less than what we wanted
      if (currentValue < window.__lastSetQuantity && currentValue < targetQty) {
        console.log("✅ Method 3: Quantity input was reset");
        return {
          detected: true,
          maxQty: currentValue,
          method: 'inputReset',
          text: `Quantity was reset from ${window.__lastSetQuantity} to ${currentValue}`
        };
      }
    }

    // Method 4: Check for specific Magento/Kogland patterns
    const qtyErrorEl = document.getElementById('qty-error');
    if (qtyErrorEl && qtyErrorEl.offsetParent !== null) {
      const text = qtyErrorEl.innerText?.toLowerCase() || '';
      if (text.length > 0) {
        const numberMatch = text.match(/(\d+)/);
        const maxQty = numberMatch ? parseInt(numberMatch[1]) : null;

        // CRITICAL: Only trigger if maxQty is LESS than what we're requesting
        if (maxQty && maxQty < targetQty) {
          console.log("✅ Method 4: Found #qty-error element");
          console.log(`Error text: "${text}"`);
          console.log(`Max qty (${maxQty}) < Target qty (${targetQty}) - triggering limit`);

          return {
            detected: true,
            maxQty: maxQty,
            method: 'qty-error-id',
            text: text
          };
        } else {
          console.log(`Ignoring qty-error: max ${maxQty} >= target ${targetQty}`);
        }
      }
    }

    console.log("❌ No quantity errors detected");
    return { detected: false };
  };

  // ---------- Detect whether valid action buttons exist ----------

  const hasActionButtons = !!document.querySelector(
    "button[id*='add'], button[id*='buy'], button[name*='add'], \
     [id*='add-to-cart'], [id*='buy-now'], \
     button span, a span"
  );

  if (!hasActionButtons) {
    console.log("No UI interaction candidates found");
    sendOutcome({ outcome: "NO_UI_CHANGE", reason: "no_ui_elements" });
    return;
  }

  // ---------- Button scoring ----------

  const buttons = [
    ...document.querySelectorAll(
      "button, a, [role='button'], input[type='button']"
    )
  ];

  const candidates = buttons
    .filter(isVisible)
    .filter(el => !isInNoiseZone(el))
    .map(el => {
      const text = el.innerText?.toLowerCase().trim() ?? "";
      let score = 0;

      if (el.id?.includes("add-to-cart")) score += 6;
      if (el.id?.includes("buy-now")) score += 6;
      if (el.name?.includes("add")) score += 2;

      if (text.includes("add to cart")) score += 5;
      else if (text.includes("add")) score += 2;

      if (text.includes("buy now")) score += 4;
      if (text.includes("cart")) score += 1;
      if (text.includes("buy")) score += 1;

      return { el, text, score };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score);

  const top = candidates[0];
  if (!top) {
    console.log("No valid action candidates — exiting");
    sendOutcome({ outcome: "NO_UI_CHANGE", reason: "no_candidates" });
    return;
  }

  console.log("Selected primary action:", top.text, top.el);

  // ---------- Get target quantity from window global ----------

  const targetQty = window.__autoSupplyQty || 1;
  console.log(`Target quantity: ${targetQty}`);

  // ---------- Pre‑state snapshot ----------

  const stateBefore = {
    cartBadge: getCartBadge(),
    buttonText: getButtonState(top.el),
    url: location.href
  };

  // ---------- Handle quantity selection (async wrapper) ----------

  (async () => {
    let quantitySelector = findQuantitySelector();
    let finalQty = targetQty;
    let usedMultipleClicks = false;

    if (quantitySelector) {
      console.log('Found quantity selector:', quantitySelector.type);
      const result = await setQuantity(quantitySelector, targetQty);

      if (!result.success && result.adjustedQty < targetQty && result.reason) {
        // Quantity was limited by the site (detected BEFORE clicking)
        console.warn(`Quantity limited: ${result.reason}`);
        finalQty = result.adjustedQty;

        // Send message to background to ask user
        sendOutcome({
          outcome: "QUANTITY_LIMITED",
          requestedQty: targetQty,
          maxQty: result.adjustedQty,
          reason: result.reason
        });

        // Wait for user decision
        return; // Exit here, user will approve/reject via background.js
      } else if (result.success) {
        console.log(`Successfully set quantity to ${result.adjustedQty} via ${result.method}`);
        finalQty = result.adjustedQty;
      } else {
        console.warn(`Failed to set quantity to ${targetQty}, will try alternative methods`);
        quantitySelector = null; // Mark as failed so we try multi-click
      }
    } else {
      console.log('No quantity selector found initially - will try after click');
    }

    // Store final quantity for later use
    window.__autoSupplyFinalQty = finalQty;

    // ========== START ERROR MONITORING BEFORE CLICKING ==========
    startErrorMonitoring();

    // ---------- Safe click (with intelligent fallback) ----------

    try {
      top.el.scrollIntoView({ behavior: "smooth", block: "center" });

      if (quantitySelector && quantitySelector.type !== 'none') {
        // If we successfully set quantity, click once
        top.el.click();
        console.log("Single click executed (quantity set via selector)");

        // Wait a moment and check if a quantity popup appeared
        await sleep(500);
        const popupSelector = checkForQuantityPopup();
        if (popupSelector) {
          console.log("📦 Quantity popup detected after click!");
          await setQuantity(popupSelector, targetQty);
          // Find and click confirm/add in popup
          const confirmBtn = document.querySelector("[class*='modal'] button[class*='add'], [class*='popup'] button[class*='confirm'], [role='dialog'] button[class*='add']");
          if (confirmBtn && isVisible(confirmBtn)) {
            confirmBtn.click();
          }
        }
      } else if (targetQty > 1) {
        // No quantity selector - try clicking once first to see if one appears
        console.log("Clicking once to check for quantity popup...");
        top.el.click();
        await sleep(800);

        // Check if a quantity popup appeared after the click
        const popupSelector = checkForQuantityPopup();
        if (popupSelector) {
          console.log("📦 Quantity popup appeared after click!");
          await setQuantity(popupSelector, targetQty);
          // Look for confirm button in popup
          const confirmBtn = document.querySelector("[class*='modal'] button, [class*='popup'] button[class*='add'], [class*='popup'] button[class*='confirm']");
          if (confirmBtn && isVisible(confirmBtn)) {
            confirmBtn.click();
          }
        } else {
          // No popup - use multiple clicks as fallback
          console.log(`No popup detected. Clicking ${targetQty - 1} more times...`);
          usedMultipleClicks = true;
          for (let i = 1; i < targetQty; i++) {
            await sleep(300);
            top.el.click();
            console.log(`Click ${i + 1}/${targetQty}`);
          }
        }
      } else {
        // Single item, just click
        top.el.click();
        console.log("Single click executed (qty = 1)");
      }
    } catch (e) {
      console.warn("Click failed safely:", e);
      stopErrorMonitoring();
      sendOutcome({ outcome: "NO_UI_CHANGE", reason: "click_error" });
      return;
    }

    // ---------- Verify outcome with multiple detection passes ----------
    // Wait for page to update - use longer timeout for slow sites and page refreshes

    let checkCount = 0;
    const maxChecks = 16; // Check every 500ms for 8 seconds (up from 3s)
    let pageNavigating = false;
    let initialUrl = location.href;

    // Detect page refresh/navigation - some sites refresh after cart add
    const beforeUnloadHandler = () => {
      console.log("🔄 Page navigation detected!");
      pageNavigating = true;
    };
    window.addEventListener('beforeunload', beforeUnloadHandler);

    // Also monitor readyState changes for AJAX page loads
    let readyStateChanged = false;
    const originalReadyState = document.readyState;

    const checkInterval = setInterval(() => {
      checkCount++;
      console.log(`⏱️ Check ${checkCount}/${maxChecks}...`);

      // Run error detection
      const errorResult = detectQuantityError(quantitySelector, targetQty, finalQty);

      if (errorResult.detected) {
        console.warn(`🚨 QUANTITY ERROR DETECTED (${errorResult.method}): ${errorResult.text}`);

        stopErrorMonitoring();
        clearInterval(checkInterval);

        sendOutcome({
          outcome: "QUANTITY_LIMITED",
          requestedQty: targetQty,
          maxQty: errorResult.maxQty,
          reason: `Maximum order quantity is ${errorResult.maxQty}`
        });
        return;
      }

      // Check if page has navigated/refreshed (strong success signal)
      const currentUrl = location.href;
      const urlNavigated = currentUrl !== initialUrl;

      if (pageNavigating || urlNavigated) {
        console.log("✅ Page navigation/refresh detected - treating as SUCCESS");
        stopErrorMonitoring();
        clearInterval(checkInterval);
        window.removeEventListener('beforeunload', beforeUnloadHandler);

        sendOutcome({
          outcome: "SUCCESS",
          signals: {
            cartBadgeChanged: true,
            buttonChanged: false,
            urlChanged: true,
            minicartOpened: false,
            pageRefreshed: true
          },
          button: top.text,
          mode: "EXTENSION",
          quantity: finalQty
        });
        return;
      }

      // Only check for success signals after sufficient time has passed
      if (checkCount >= 4) { // After 2 seconds
        const stateAfter = {
          cartBadge: getCartBadge(),
          buttonText: getButtonState(top.el),
          url: location.href
        };

        const signals = {
          cartBadgeChanged: stateBefore.cartBadge !== stateAfter.cartBadge,
          buttonChanged: stateBefore.buttonText !== stateAfter.buttonText,
          urlChanged: stateBefore.url !== stateAfter.url,
          minicartOpened: !!document.querySelector(
            "[class*='mini-cart'], [class*='cart-drawer'], [id*='mini'], [class*='minicart']"
          ),
          // Additional success indicators
          successMessage: !!document.querySelector(
            "[class*='success'], [class*='added'], [class*='confirmation']"
          )
        };

        const success =
          signals.cartBadgeChanged ||
          signals.buttonChanged ||
          signals.urlChanged ||
          signals.minicartOpened ||
          signals.successMessage;

        if (success) {
          console.log("✅ SUCCESS detected on check " + checkCount);

          stopErrorMonitoring();
          clearInterval(checkInterval);
          window.removeEventListener('beforeunload', beforeUnloadHandler);

          sendOutcome({
            outcome: "SUCCESS",
            signals,
            button: top.text,
            mode: "EXTENSION",
            quantity: finalQty
          });

          // ---------- Auto-redirect to cart after success ----------
          console.log("Attempting to redirect to cart...");

          setTimeout(() => {
            const redirected = navigateToCart();
            if (redirected) {
              console.log("Redirecting to cart page...");
            } else {
              console.warn("Could not find cart button on page");
            }
          }, 1500);
          return;
        }
      }

      // Last check - if we've waited long enough without success or error
      if (checkCount >= maxChecks) {
        console.log("⚠️ No success or error detected after maximum wait time (8s)");

        stopErrorMonitoring();
        clearInterval(checkInterval);
        window.removeEventListener('beforeunload', beforeUnloadHandler);

        sendOutcome({
          outcome: "NO_UI_CHANGE",
          signals: {
            cartBadgeChanged: false,
            buttonChanged: false,
            urlChanged: false,
            minicartOpened: false
          },
          button: top.text,
          mode: "EXTENSION"
        });
      }
    }, 500); // Check every 500ms

  })();

  // ========== Function called when user approves quantity limit ==========
  window.continueWithAdjustedQuantity = function (maxQty) {
    console.log("✅ User approved adjusted quantity, continuing with auto-proceed...");
    console.log(`📦 Will add ${maxQty} units to cart`);

    // Helper functions (re-declared for scope)
    const isVisible = el => {
      const r = el.getBoundingClientRect();
      return r.width > 30 && r.height > 20 && r.bottom > 0;
    };

    const isInNoiseZone = el =>
      el.closest("header, footer, nav, #nav-main, #nav-flyout, .nav-assistant") ||
      el.id?.startsWith("nav-") ||
      el.innerText?.toLowerCase().includes("protection") ||
      el.innerText?.toLowerCase().includes("warranty");

    const getCartBadge = () =>
      document.querySelector("#cart, #nav-cart, [id*='cart'], .cart-count, .cart-badge, [class*='cart']")
        ?.innerText?.trim();

    const getButtonState = el => el?.innerText?.toLowerCase().trim();

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    // Find and set quantity selector to maxQty
    const findQuantitySelector = () => {
      const quantityInputs = [
        ...document.querySelectorAll(
          "input[type='number'], input[name*='quantity'], input[id*='quantity'], input[name*='qty'], input[id*='qty']"
        )
      ].filter(isVisible);

      if (quantityInputs.length > 0) {
        return { type: 'input', element: quantityInputs[0] };
      }

      const quantitySelects = [
        ...document.querySelectorAll(
          "select[name*='quantity'], select[id*='quantity'], select[name*='qty'], select[id*='qty']"
        )
      ].filter(isVisible);

      if (quantitySelects.length > 0) {
        return { type: 'select', element: quantitySelects[0] };
      }

      return null;
    };

    // Set quantity to maxQty
    const quantitySelector = findQuantitySelector();
    if (quantitySelector) {
      console.log(`🔢 Setting quantity to ${maxQty}`);
      if (quantitySelector.type === 'input') {
        quantitySelector.element.value = maxQty;
        quantitySelector.element.dispatchEvent(new Event('change', { bubbles: true }));
        quantitySelector.element.dispatchEvent(new Event('input', { bubbles: true }));
      } else if (quantitySelector.type === 'select') {
        const options = [...quantitySelector.element.options];
        const matchingOption = options.find(opt =>
          opt.value == maxQty || opt.text.includes(maxQty.toString())
        );
        if (matchingOption) {
          quantitySelector.element.value = matchingOption.value;
          quantitySelector.element.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    }

    // Find "Add to Cart" button
    const buttons = [...document.querySelectorAll("button, a, [role='button'], input[type='button']")];

    const candidates = buttons
      .filter(isVisible)
      .filter(el => !isInNoiseZone(el))
      .map(el => {
        const text = el.innerText?.toLowerCase().trim() ?? "";
        let score = 0;

        if (el.id?.includes("add-to-cart")) score += 6;
        if (el.id?.includes("buy-now")) score += 6;
        if (el.name?.includes("add")) score += 2;

        if (text.includes("add to cart")) score += 5;
        else if (text.includes("add")) score += 2;

        if (text.includes("buy now")) score += 4;
        if (text.includes("cart")) score += 1;
        if (text.includes("buy")) score += 1;

        return { el, text, score };
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score);

    const top = candidates[0];
    if (!top) {
      console.error("❌ Could not find add to cart button");
      try {
        chrome.runtime?.sendMessage({
          type: "EXECUTION_RESULT",
          source: "EXECUTOR",
          outcome: "NO_UI_CHANGE",
          mode: "EXTENSION"
        });
      } catch (_) { }
      return;
    }

    console.log(`🛒 Found button: "${top.text}"`);

    // Get cart state before clicking
    const stateBefore = {
      cartBadge: getCartBadge(),
      buttonText: getButtonState(top.el),
      url: location.href
    };

    console.log("📊 State before click:", stateBefore);

    // Click the button
    try {
      top.el.scrollIntoView({ behavior: "smooth", block: "center" });
      top.el.click();
      console.log(`✅ Clicked "Add to Cart" with quantity ${maxQty}`);
    } catch (e) {
      console.error("❌ Click failed:", e);
      try {
        chrome.runtime?.sendMessage({
          type: "EXECUTION_RESULT",
          source: "EXECUTOR",
          outcome: "NO_UI_CHANGE",
          mode: "EXTENSION"
        });
      } catch (_) { }
      return;
    }

    // Wait and verify success, then auto-navigate to cart
    let checkCount = 0;
    const maxChecks = 6;

    const checkInterval = setInterval(() => {
      checkCount++;
      console.log(`⏱️ Check ${checkCount}/${maxChecks} for success...`);

      if (checkCount >= 4) { // After 2 seconds
        const stateAfter = {
          cartBadge: getCartBadge(),
          buttonText: getButtonState(top.el),
          url: location.href
        };

        console.log("📊 State after click:", stateAfter);

        const signals = {
          cartBadgeChanged: stateBefore.cartBadge !== stateAfter.cartBadge,
          buttonChanged: stateBefore.buttonText !== stateAfter.buttonText,
          urlChanged: stateBefore.url !== stateAfter.url,
          minicartOpened: !!document.querySelector("[class*='mini-cart'], [class*='cart-drawer'], [id*='mini']")
        };

        console.log("📊 Signals:", signals);

        const success =
          signals.cartBadgeChanged ||
          signals.buttonChanged ||
          signals.urlChanged ||
          signals.minicartOpened;

        if (success) {
          console.log("✅ SUCCESS - Item added to cart!");
          clearInterval(checkInterval);

          // Send AUTO_PROCEEDED outcome (no user confirmation needed)
          try {
            chrome.runtime?.sendMessage({
              type: "EXECUTION_RESULT",
              source: "EXECUTOR",
              outcome: "AUTO_PROCEEDED",
              quantity: maxQty,
              mode: "EXTENSION"
            });
          } catch (_) { }

          // Navigate to cart after a short delay
          setTimeout(() => {
            const cartSelectors = [
              "a[href*='/cart']",
              "a[href*='/shopping-cart']",
              "a[href*='/checkout']",
              "[id*='cart-link']",
              "[class*='cart-link']",
              "a[aria-label*='cart' i]",
              "button[aria-label*='cart' i]"
            ];

            for (const selector of cartSelectors) {
              const elements = [...document.querySelectorAll(selector)].filter(isVisible);
              if (elements.length > 0) {
                console.log('🛒 Found cart link, clicking:', elements[0]);
                elements[0].click();
                console.log("🛒 Redirecting to cart page...");
                return;
              }
            }
            console.warn("⚠️ Could not find cart button on page");
          }, 1500);
          return;
        }
      }

      // Last check
      if (checkCount >= maxChecks) {
        console.log("⚠️ No success detected after adjusted quantity click");
        clearInterval(checkInterval);

        try {
          chrome.runtime?.sendMessage({
            type: "EXECUTION_RESULT",
            source: "EXECUTOR",
            outcome: "NO_UI_CHANGE",
            mode: "EXTENSION"
          });
        } catch (_) { }
      }
    }, 500);
  };

})();
