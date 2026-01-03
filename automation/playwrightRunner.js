import { chromium } from "playwright";

export async function runPlaywrightFallback(job) {
  const { url, intent = "add_to_cart", userDataDir = "./autosupply-profile" } = job;

  console.log("Playwright escalation job:", job);

  const browser = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    viewport: { width: 1400, height: 900 }
  });

  const page = await browser.newPage();

  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(1500);

    // ---- Snapshot before ----
    const before = await snapshot(page);

    // ---- Locate CTA (mirrors extension logic) ----
    const button = await findPrimaryButton(page);

    if (!button) {
      console.log("No CTA candidate found");
      return { outcome: "NO_CHANGE", mode: "PLAYWRIGHT" };
    }

    console.log("CTA:", button.meta);

    await button.locator.scrollIntoViewIfNeeded();
    await button.locator.click({ timeout: 5000 });

    await page.waitForTimeout(2000);

    // ---- Snapshot after ----
    const after = await snapshot(page);
    const signals = diff(before, after);

    const success =
      signals.cartBadgeChanged ||
      signals.buttonChanged ||
      signals.urlChanged ||
      signals.minicartOpened;

    return {
      outcome: success ? "SUCCESS" : "NO_CHANGE",
      mode: "PLAYWRIGHT",
      signals
    };

  } catch (err) {
    console.warn("Playwright fallback error:", err);

    if (String(err).toLowerCase().includes("login"))
      return { outcome: "LOGIN_REQUIRED", mode: "PLAYWRIGHT" };

    return { outcome: "STILL_BLOCKED", mode: "PLAYWRIGHT" };

  } finally {
    await page.close(); // keep session for later runs
  }
}

async function findPrimaryButton(page) {
  const matches = await page.locator("button, a, [role='button']").elementHandles();

  let best = null;

  for (const el of matches) {
    const text = (await el.innerText()).toLowerCase().trim();
    const id = await el.getAttribute("id");

    let score = 0;
    if (id?.includes("add-to-cart")) score += 5;
    if (id?.includes("buy-now")) score += 5;
    if (text.includes("add to cart")) score += 4;
    if (text.includes("buy now")) score += 4;

    if (score <= 0) continue;

    if (!best || score > best.score)
      best = { locator: page.locator(`xpath=${await el.evaluate(genXPath)}`), score, meta: { text, id } };
  }

  return best;

  function genXPath(node) {
    if (node.id) return `//*[@id="${node.id}"]`;
    const parts = [];
    while (node && node.nodeType === 1) {
      let i = 1, sib = node.previousSibling;
      while (sib) { if (sib.nodeName === node.nodeName) i++; sib = sib.previousSibling; }
      parts.unshift(`${node.nodeName}[${i}]`);
      node = node.parentNode;
    }
    return "/" + parts.join("/");
  }
}

async function snapshot(page) {
  return await page.evaluate(() => ({
    cartBadge: document.body.innerText.match(/\b(\d+)\s+items?\s+in\s+cart\b/i)?.[1] ?? null,
    buttonText: document
      .querySelector("#add-to-cart-button, button[id*='add']")
      ?.innerText?.toLowerCase().trim() ?? null,
    url: location.href,
    minicartOpened: !!document.querySelector("[class*='mini-cart'], [id*='mini-cart']")
  }));
}

function diff(a, b) {
  return {
    cartBadgeChanged: a.cartBadge !== b.cartBadge,
    buttonChanged: a.buttonText !== b.buttonText,
    urlChanged: a.url !== b.url,
    minicartOpened: !a.minicartOpened && b.minicartOpened
  };
}
