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
    } catch (_) {}
  };

  const findQuantitySelector = () => {
    // Look for quantity input fields (number inputs)
    const quantityInputs = [
      ...document.querySelectorAll(
        "input[type='number'], input[name*='quantity'], input[id*='quantity'], input[name*='qty'], input[id*='qty']"
      )
    ].filter(isVisible);

    if (quantityInputs.length > 0) {
      return { type: 'input', element: quantityInputs[0] };
    }

    // Look for quantity select dropdowns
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

  const setQuantity = (selector, targetQty) => {
    if (!selector) return { success: false, adjustedQty: targetQty };

    try {
      if (selector.type === 'input') {
        // For number inputs, set the value directly
        const input = selector.element;
        const maxQty = parseInt(input.max) || parseInt(input.getAttribute('max')) || Infinity;
        const minQty = parseInt(input.min) || parseInt(input.getAttribute('min')) || 1;

        // Check if target exceeds maximum
        if (maxQty < Infinity && targetQty > maxQty) {
          console.warn(`Target quantity ${targetQty} exceeds maximum ${maxQty}`);
          return { success: false, adjustedQty: maxQty, reason: `Maximum order quantity is ${maxQty}` };
        }

        const actualQty = Math.max(minQty, Math.min(targetQty, maxQty));
        input.value = actualQty;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('blur', { bubbles: true }));

        console.log(`Set quantity input to ${actualQty}`);

        // Store for later validation check
        window.__lastSetQuantity = actualQty;

        return { success: true, adjustedQty: actualQty };
      } else if (selector.type === 'select') {
        // For select dropdowns, find the option matching the quantity
        const select = selector.element;
        const options = [...select.options];
        const matchingOption = options.find(opt =>
          opt.value == targetQty || opt.text.includes(targetQty.toString())
        );

        if (matchingOption) {
          select.value = matchingOption.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
          console.log(`Selected quantity option: ${matchingOption.text}`);
          return { success: true, adjustedQty: targetQty };
        } else {
          // Find maximum available option
          const numericOptions = options
            .map(opt => parseInt(opt.value) || parseInt(opt.text))
            .filter(num => !isNaN(num))
            .sort((a, b) => b - a);

          const maxAvailable = numericOptions[0];

          if (maxAvailable && maxAvailable < targetQty) {
            console.warn(`Quantity ${targetQty} not available in dropdown. Maximum: ${maxAvailable}`);
            return { success: false, adjustedQty: maxAvailable, reason: `Maximum order quantity is ${maxAvailable}` };
          }

          return { success: false, adjustedQty: targetQty };
        }
      }
    } catch (e) {
      console.warn('Failed to set quantity:', e);
      return { success: false, adjustedQty: targetQty };
    }
    return { success: false, adjustedQty: targetQty };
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
        console.log("✅ Method 2: Found error via querySelector");
        console.log(`Error text: "${text}"`);
        console.log(`Error ID: ${error.id}, Class: ${error.className}`);

        const numberMatch = text.match(/(\d+)/);
        const maxQty = numberMatch ? parseInt(numberMatch[1]) : null;

        return {
          detected: true,
          maxQty: maxQty || finalQty,
          method: 'querySelector',
          text: text
        };
      }
    }

    // Method 3: Check if quantity input was reset
    if (quantitySelector && window.__lastSetQuantity) {
      const currentValue = parseInt(quantitySelector.element.value);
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
        console.log("✅ Method 4: Found #qty-error element");
        console.log(`Error text: "${text}"`);

        const numberMatch = text.match(/(\d+)/);
        const maxQty = numberMatch ? parseInt(numberMatch[1]) : null;

        return {
          detected: true,
          maxQty: maxQty || finalQty,
          method: 'qty-error-id',
          text: text
        };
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

  // ---------- Handle quantity selection ----------

  const quantitySelector = findQuantitySelector();
  let finalQty = targetQty;

  if (quantitySelector) {
    console.log('Found quantity selector:', quantitySelector);
    const result = setQuantity(quantitySelector, targetQty);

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
      console.log(`Successfully set quantity to ${result.adjustedQty}`);
      finalQty = result.adjustedQty;
    } else {
      console.warn(`Failed to set quantity to ${targetQty}, will try multiple clicks`);
    }
  } else {
    console.log('No quantity selector found on page');
  }

  // Store final quantity for later use
  window.__autoSupplyFinalQty = finalQty;

  // ========== START ERROR MONITORING BEFORE CLICKING ==========
  startErrorMonitoring();

  // ---------- Safe click (single or multiple based on quantity) ----------

  try {
    top.el.scrollIntoView({ behavior: "smooth", block: "center" });

    if (quantitySelector) {
      // If we found and set a quantity selector, click once
      top.el.click();
      console.log("Single click executed (quantity set via selector)");
    } else {
      // If no quantity selector, click multiple times
      console.log(`Clicking "Add to Cart" ${finalQty} times...`);

      // Use async IIFE to handle clicks with delays
      (async () => {
        for (let i = 0; i < finalQty; i++) {
          top.el.click();
          console.log(`Click ${i + 1}/${finalQty}`);

          // Small delay between clicks to allow page to process
          if (i < finalQty - 1) {
            await sleep(100);
          }
        }
      })();
    }
  } catch (e) {
    console.warn("Click failed safely:", e);
    stopErrorMonitoring();
    sendOutcome({ outcome: "NO_UI_CHANGE", reason: "click_error" });
    return;
  }

  // ---------- Verify outcome with multiple detection passes ----------
  // Wait for page to update - use longer timeout for error detection

  let checkCount = 0;
  const maxChecks = 6; // Check every 500ms for 3 seconds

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

    // Only check for success after sufficient time has passed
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
          "[class*='mini-cart'], [class*='cart-drawer'], [id*='mini']"
        )
      };

      const success =
        signals.cartBadgeChanged ||
        signals.buttonChanged ||
        signals.urlChanged ||
        signals.minicartOpened;

      if (success) {
        console.log("✅ SUCCESS detected on check " + checkCount);

        stopErrorMonitoring();
        clearInterval(checkInterval);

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
      console.log("⚠️ No success or error detected after maximum wait time");

      stopErrorMonitoring();
      clearInterval(checkInterval);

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
window.continueWithAdjustedQuantity = function(maxQty) {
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
    } catch (_) {}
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
    } catch (_) {}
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
        } catch (_) {}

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
      } catch (_) {}
    }
  }, 500);
};
