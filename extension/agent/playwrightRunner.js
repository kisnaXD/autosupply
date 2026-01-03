import { chromium } from "playwright";

export async function runPlaywrightFallback(job) {
  const { url, intent = "add_to_cart" } = job;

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

    // Perform single safe click
    const button = await page.locator(`xpath=${candidate.xpath}`);
    await button.scrollIntoViewIfNeeded();
    await button.click({ timeout: 5000 });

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
    } else {
      outcome = "NO_CHANGE";
    }

    return {
      outcome,
      mode: "PLAYWRIGHT",
      signals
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
