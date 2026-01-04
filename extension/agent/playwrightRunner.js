import { chromium } from "playwright";

export async function runPlaywrightFallback(job) {
  const { url, intent = "add_to_cart" } = job;
  const TARGET_QTY = job.recommendedQty ?? 1;


  console.log("Playwright escalation started:", job);

  // ⭐ Reuse browser profile (so login session persists)
  const browser = await chromium.launchPersistentContext(
    job.userDataDir ?? "./user-profile",
    {
      headless: false,
      viewport: { width: 1400, height: 900 }
    }
  );

  const page = await browser.newPage();

  let outcome = "NO_CHANGE";

  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });

    // Wait for page to settle
    await page.waitForTimeout(1500);

    // --- Candidate selection (mirrors extension executor) ---
    const candidate = await page.evaluate(() => {
      const isVisible = el => {
        const r = el.getBoundingClientRect();
        return r.width > 30 && r.height > 20 && r.bottom > 0;
      };

      const buttons = [
        ...document.querySelectorAll("button, a, [role='button']")
      ];

      const scored = buttons.map(el => {
        const text = (el.innerText || "").toLowerCase().trim();

        let score = 0;
        if (el.id?.includes("add-to-cart")) score += 5;
        if (el.id?.includes("buy-now")) score += 5;
        if (text.includes("add to cart")) score += 4;
        if (text.includes("buy now")) score += 4;

        return { text, score, selector: el.outerHTML.slice(0, 120), el };
      });

      const ranked = scored
        .filter(x => x.score > 0)
        .filter(x => isVisible(x.el))
        .sort((a, b) => b.score - a.score);

      const top = ranked[0];
      if (!top) return null;

      // Return reference path instead of node
      return {
        text: top.text,
        xpath: generateXPath(top.el)
      };

      function generateXPath(el) {
        if (!el) return null;
        if (el.id) return `//*[@id="${el.id}"]`;
        const parts = [];
        while (el && el.nodeType === 1) {
          let index = 1;
          let sibling = el.previousSibling;
          while (sibling) {
            if (sibling.nodeName === el.nodeName) index++;
            sibling = sibling.previousSibling;
          }
          parts.unshift(`${el.nodeName}[${index}]`);
          el = el.parentNode;
        }
        return "/" + parts.join("/");
      }
    });

    if (!candidate) {
      console.log("No candidate CTA found");
      outcome = "NO_CHANGE";
      return { outcome };
    }

    console.log("Selected CTA:", candidate);

    // Pre‑state snapshot
    const stateBefore = await snapshotSignals(page);

    // ---------- Handle quantity selection ----------
    const quantitySet = await page.evaluate((targetQty) => {
      // Look for quantity input fields
      const quantityInputs = [
        ...document.querySelectorAll(
          "input[type='number'], input[name*='quantity'], input[id*='quantity'], input[name*='qty'], input[id*='qty']"
        )
      ].filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0;
      });

      if (quantityInputs.length > 0) {
        const input = quantityInputs[0];
        input.value = targetQty;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        console.log(`Set quantity input to ${targetQty}`);
        return true;
      }

      // Look for quantity select dropdowns
      const quantitySelects = [
        ...document.querySelectorAll(
          "select[name*='quantity'], select[id*='quantity'], select[name*='qty'], select[id*='qty']"
        )
      ].filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0;
      });

      if (quantitySelects.length > 0) {
        const select = quantitySelects[0];
        const options = [...select.options];
        const matchingOption = options.find(opt =>
          opt.value == targetQty || opt.text.includes(targetQty.toString())
        );

        if (matchingOption) {
          select.value = matchingOption.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
          console.log(`Selected quantity option: ${matchingOption.text}`);
          return true;
        }
      }

      return false;
    }, TARGET_QTY);

    console.log(`Quantity selector ${quantitySet ? 'found and set' : 'not found'}`);

    // Perform click (single if quantity set, multiple if not)
    const button = await page.locator(`xpath=${candidate.xpath}`);
    await button.scrollIntoViewIfNeeded();

    if (quantitySet) {
      // Single click when quantity was set via selector
      await button.click({ timeout: 5000 });
      console.log(`Single click executed (quantity set to ${TARGET_QTY} via selector)`);
    } else {
      // Multiple clicks when no quantity selector
      console.log(`Clicking ${TARGET_QTY} times...`);
      for (let i = 0; i < TARGET_QTY; i++) {
        await button.click({ timeout: 5000 });
        await page.waitForTimeout(100);
        console.log(`Click ${i + 1}/${TARGET_QTY}`);
      }
    }

    console.log("Click executed — waiting for signals…");

    await page.waitForTimeout(2000);

    // Post‑state
    const stateAfter = await snapshotSignals(page);

    const signals = compareSignals(stateBefore, stateAfter);

    if (
      signals.cartBadgeChanged ||
      signals.buttonChanged ||
      signals.urlChanged ||
      signals.minicartOpened
    ) {
      outcome = "SUCCESS";

      // ---------- Auto-redirect to cart after success ----------
      console.log("Attempting to redirect to cart...");

      try {
        await page.waitForTimeout(1500); // Wait for cart update

        // Try to find and click cart link
        const cartNavigated = await page.evaluate(() => {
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
            const cartLink = document.querySelector(selector);
            if (cartLink && cartLink.offsetParent !== null) {
              console.log('Found cart link, clicking:', cartLink);
              cartLink.click();
              return true;
            }
          }

          // No URL fallback - only click cart buttons
          console.warn('Could not find cart button/link on page - skipping cart navigation');
          return false;
        });

        if (cartNavigated) {
          console.log("Successfully initiated cart navigation");
          await page.waitForTimeout(1000); // Wait for navigation to start
        } else {
          console.warn("Could not find cart link");
        }
      } catch (err) {
        console.warn("Cart navigation failed:", err);
      }

    } else {
      outcome = "NO_CHANGE";
    }

    return {
      outcome,
      mode: "PLAYWRIGHT",
      signals,
      quantity: TARGET_QTY
    };
  } catch (err) {
    console.warn("Playwright escalation error:", err);

    if (String(err).includes("login")) outcome = "LOGIN_REQUIRED";
    else outcome = "STILL_BLOCKED";

    return { outcome, mode: "PLAYWRIGHT" };
  } finally {
    // Do NOT close browser — keeps session for future actions
    await page.close();
  }
}

async function snapshotSignals(page) {
  return await page.evaluate(() => ({
    cartBadge: document.body.innerText.match(/\b(\d+)\s+items?\s+in\s+cart\b/i)?.[1] ?? null,
    buttonText: document
      .querySelector("#add-to-cart-button, button[id*='add']")
      ?.innerText?.toLowerCase()
      .trim() ?? null,
    url: location.href,
    minicartOpened: !!document.querySelector("[class*='mini-cart'], [id*='mini-cart']")
  }));
}

function compareSignals(a, b) {
  return {
    cartBadgeChanged: a.cartBadge !== b.cartBadge,
    buttonChanged: a.buttonText !== b.buttonText,
    urlChanged: a.url !== b.url,
    minicartOpened: !a.minicartOpened && b.minicartOpened
  };
}
