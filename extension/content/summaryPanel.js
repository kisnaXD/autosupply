window.AutoSupplyUI = (() => {

  const ensureRoot = () => {
    let root = document.getElementById("autosupply-summary-root");
    if (!root) {
      root = document.createElement("div");
      root.id = "autosupply-summary-root";
      document.body.appendChild(root);
    }
    return root;
  };

  const colors = {
    SUCCESS:  { bg: "#123c20", border: "#1dd16a", icon: "✔" },
    NO_UI_CHANGE: { bg: "#3a310f", border: "#f5c85c", icon: "⚠" },
    LOGIN_REQUIRED: { bg: "#401b12", border: "#ff6b6b", icon: "🔒" },
    BLOCKED: { bg: "#401b12", border: "#ff6b6b", icon: "⛔" },
    ESCALATING: { bg: "#14233c", border: "#4c8bf5", icon: "⟳" }
  };

  const friendlyTextFor = (o) => ({
    SUCCESS: "Product added",
    NO_UI_CHANGE: "Could not confirm action",
    LOGIN_REQUIRED: "Login required to continue",
    BLOCKED: "Action blocked — site protection detected",
    ESCALATING: "Escalating via Playwright…"
  }[o] ?? "Status update");

  const renderPanel = (data) => {
    const root = ensureRoot();

    const state = colors[data.outcome] ?? colors.NO_UI_CHANGE;
    const headline = friendlyTextFor(data.outcome);

    const needsEscalate =
      data.outcome === "NO_UI_CHANGE" ||
      data.outcome === "BLOCKED" ||
      data.outcome === "LOGIN_REQUIRED";

    root.innerHTML = `
      <div style="
        position: fixed;
        bottom: 18px;
        right: 18px;
        z-index: 999999;
        background: ${state.bg};
        border: 1px solid ${state.border};
        border-radius: 12px;
        padding: 14px 16px;
        color: #fff;
        font-family: system-ui, Arial;
        box-shadow: 0 10px 24px rgba(0,0,0,.35);
        max-width: 360px;
      ">
        <div style="
          display:flex;
          align-items:center;
          gap:8px;
          font-weight:700;
          margin-bottom:4px;
        ">
          <span style="font-size:16px">${state.icon}</span>
          <span>AutoSupply</span>
        </div>

        <div style="font-size:14px; line-height:1.45; margin-bottom:4px;">
          ${headline}
        </div>

        <button id="autosupply-details-toggle" style="
          margin-top:6px;
          background:#2b2b2b;
          color:#fff;
          border:none;
          padding:6px 8px;
          border-radius:6px;
          cursor:pointer;
        ">Details</button>

        <div id="autosupply-details" style="
          display:none;
          margin-top:8px;
          font-size:12px;
          opacity:.9;
        ">
          <b>Mode:</b> ${data.mode ?? "EXTENSION"}<br>
          <b>Outcome:</b> ${data.outcome}<br>
          <b>Button:</b> ${data.button || "—"}<br>

          ${
            data.signals
              ? `<div style="margin-top:6px;">
                  <b>Signals:</b><br>
                  cartBadgeChanged: ${data.signals.cartBadgeChanged}<br>
                  buttonChanged: ${data.signals.buttonChanged}<br>
                  urlChanged: ${data.signals.urlChanged}<br>
                  minicartOpened: ${data.signals.minicartOpened}
                </div>`
              : ""
          }
        </div>

        <div style="margin-top:10px; display:flex; gap:6px;">
          <button id="autosupply-dismiss" style="
            flex:1;
            background:#333;
            color:#fff;
            border:none;
            padding:6px 8px;
            border-radius:6px;
            cursor:pointer;
          ">Dismiss</button>

          ${
            needsEscalate
              ? `<button id="autosupply-escalate" style="
                  flex:1;
                  background:#4c8bf5;
                  color:#fff;
                  border:none;
                  padding:6px 8px;
                  border-radius:6px;
                  cursor:pointer;
                ">Escalate</button>`
              : ""
          }
        </div>
      </div>
    `;

    // Toggle Details
    const details = root.querySelector("#autosupply-details");
    root.querySelector("#autosupply-details-toggle")
      ?.addEventListener("click", () => {
        details.style.display =
          details.style.display === "none" ? "block" : "none";
      });

    // Dismiss panel
    root.querySelector("#autosupply-dismiss")
      ?.addEventListener("click", () => root.remove());

    // Escalate → background handler
    root.querySelector("#autosupply-escalate")
      ?.addEventListener("click", () => {
        chrome.runtime?.sendMessage({
          type: "USER_REQUEST_ESCALATION",
          source: "SUMMARY_PANEL"
        });
      });

    // 🟢 Auto‑dismiss on success (3s)
    if (data.outcome === "SUCCESS") {
      setTimeout(() => root.remove(), 3000);
    }
  };

  return { renderPanel };
})();
