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

  // ---------- Collect + rank buttons ----------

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

      // Strong explicit selectors
      if (el.id?.includes("add-to-cart")) score += 6;
      if (el.id?.includes("buy-now")) score += 6;
      if (el.name?.includes("add")) score += 2;

      // Keyword scoring
      if (text.includes("add to cart")) score += 5;
      else if (text.includes("add")) score += 2;

      if (text.includes("buy now")) score += 4;
      if (text.includes("cart")) score += 1;
      if (text.includes("buy")) score += 1;

      return { el, text, score };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score);

  // ---------- Visual debug highlight ----------

  candidates.forEach(x => {
    x.el.style.outline = "3px solid orange";
    x.el.style.outlineOffset = "3px";
  });

  console.log("Executor candidates (ranked):");
  candidates.forEach((c, i) =>
    console.log(`#${i+1} [score=${c.score}] → ${c.text}`, c.el)
  );

  console.log(`Final filtered candidates: ${candidates.length}`);

  // ---------- Select top candidate ----------

  const top = candidates[0];

  if (!top) {
    console.log("No valid action candidates — exiting");
    return;
  }

  console.log("Selected primary action:", top.text, top.el);

  // ---------- Pre‑state snapshot ----------

  const stateBefore = {
    cartBadge: getCartBadge(),
    buttonText: getButtonState(top.el),
    url: location.href
  };

  // ---------- Safe single click attempt ----------

  try {
    top.el.scrollIntoView({ behavior: "smooth", block: "center" });
    top.el.click();
    console.log("Try‑click executed");
  } catch (e) {
    console.warn("Click failed safely:", e);
    return;
  }

  // ---------- Verify outcome (no retries / no spam) ----------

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
      )
    };

    console.log("Post‑state signals:", signals);

    if (
      signals.cartBadgeChanged ||
      signals.buttonChanged ||
      signals.urlChanged ||
      signals.minicartOpened
    ) {
      console.log("Result: 🎉 Action succeeded", {
        stateBefore,
        stateAfter
      });
    } else {
      console.log("Result: ⚠️ Action clicked but no obvious UI change");
    }

  }, 2000);
})();
