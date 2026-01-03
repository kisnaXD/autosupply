(async () => {
  console.log("AutoSupply executor active");

  const wait = (ms) => new Promise(r => setTimeout(r, ms));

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

  // ---------- Login / bot walls ----------

  const hasActionButtons = !!document.querySelector(
    "button[id*='add'], button[id*='buy'], button[name*='add'], \
     [id*='add-to-cart'], [id*='buy-now'], \
     button span, a span"
  );

  const loginOverlay = document.querySelector(
    "form[action*='login'], form[action*='signin'], \
     [class*='login'], [id*='login'], \
     [class*='signin'], [id*='signin']"
  );

  const overlayCoversPage =
    loginOverlay &&
    (() => {
      const r = loginOverlay.getBoundingClientRect();
      return r.height > window.innerHeight * 0.6;
    })();

  if (!hasActionButtons && overlayCoversPage) {
    sendOutcome({ outcome: "LOGIN_REQUIRED", mode: "EXTENSION" });
    return;
  }

  const pageText = document.body.innerText.toLowerCase();

  if (
    pageText.includes("verify you are human") ||
    pageText.includes("checking your browser") ||
    document.querySelector("iframe[src*='challenges.cloudflare.com']")
  ) {
    sendOutcome({ outcome: "BLOCKED", mode: "EXTENSION" });
    return;
  }

  // ---------- Rank CTA candidates ----------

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

  candidates.forEach(x => {
    x.el.style.outline = "3px solid orange";
    x.el.style.outlineOffset = "3px";
  });

  const top = candidates[0];
  if (!top) {
    sendOutcome({
      outcome: "NO_UI_CHANGE",
      reason: "no_candidates",
      mode: "EXTENSION"
    });
    return;
  }

  console.log("Selected primary action:", top.text);

  // ================================================================
  //   Quantity handling (preferred) + click fallback
  // ================================================================

  const TARGET_QTY = 3;

  const findQuantityControl = (ctaEl) => {
    const scope =
      ctaEl.closest("section, form, div, article") ?? document;

    const input =
      scope.querySelector(
        "input[type='number'], input[name*='qty'], input[id*='qty']"
      );
    if (input) return { type: "input", el: input };

    const select =
      scope.querySelector("select[name*='qty'], select[id*='qty']");
    if (select) return { type: "select", el: select };

    const plus =
      scope.querySelector(
        "a.qty-inc, button[class*='plus'], button[aria-label*='increase'], button[aria-label*='+']"
      );
    if (plus) return { type: "stepper", el: plus };

    return null;
  };

  const setQuantityIfPossible = async (target, ctaEl) => {
    const control = findQuantityControl(ctaEl);
    if (!control) return { changed: false, method: "none" };

    if (control.type === "input") {
      control.el.focus();
      control.el.value = String(target);
      control.el.dispatchEvent(new Event("input", { bubbles: true }));
      control.el.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(120);
      return { changed: true, method: "input" };
    }

    if (control.type === "select") {
      control.el.value = String(target);
      control.el.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(120);
      return { changed: true, method: "select" };
    }

    if (control.type === "stepper") {
      const valNode =
        control.el.closest("div")?.querySelector("input, span");

      let current = parseInt(
        valNode?.innerText || valNode?.value || "1"
      );
      if (isNaN(current)) current = 1;

      const clicks = Math.max(0, target - current);

      for (let i = 0; i < clicks; i++) {
        control.el.click();
        await wait(70);
      }

      return { changed: true, method: "stepper", clicks };
    }

    return { changed: false, method: "unknown" };
  };

  const qtyResult = await setQuantityIfPossible(TARGET_QTY, top.el);
  console.log("Quantity adjust outcome:", qtyResult);

  // ---------- fallback: multi‑click if qty not applied ----------

  async function multiClickFallback() {
    for (let i = 0; i < TARGET_QTY; i++) {
      try { top.el.click(); } catch {}
      await wait(90);
    }
    return { performed: true, clicks: TARGET_QTY };
  }

  const usedMultiClickFallback =
    !qtyResult.changed ? await multiClickFallback() : null;

  // ---------- Snapshot before verification ----------

  const stateBefore = {
    cartBadge: getCartBadge(),
    buttonText: getButtonState(top.el),
    url: location.href
  };

  // ---------- Verify outcome ----------

  setTimeout(() => {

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
      ),
      qtySet: qtyResult?.changed ?? false,
      qtyMethod: qtyResult?.method ?? "none",
      multiClickFallback: usedMultiClickFallback?.performed ?? false
    };

    const success =
      signals.cartBadgeChanged ||
      signals.buttonChanged ||
      signals.urlChanged ||
      signals.minicartOpened;

    sendOutcome({
      outcome: success ? "SUCCESS" : "NO_UI_CHANGE",
      signals,
      button: top.text,
      mode: "EXTENSION"
    });

  }, 2000);

})();
