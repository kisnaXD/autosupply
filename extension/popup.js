document.getElementById("run").onclick = () => {
  chrome.runtime.sendMessage({ type: "RUN_AGENT" });
};
