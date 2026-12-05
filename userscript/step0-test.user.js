// ==UserScript==
// @name         Chain Queue - Step 0 connection test
// @namespace    chain-queue
// @version      0.0.2
// @description  Tests which ways a userscript on torn.com can reach the Chain Queue worker. Makes zero requests to torn.com.
// @match        https://www.torn.com/factions.php*
// @grant        GM_xmlhttpRequest
// @connect      workers.dev
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/MareleCerb/torn-chain-queue/main/userscript/step0-test.user.js
// @downloadURL  https://raw.githubusercontent.com/MareleCerb/torn-chain-queue/main/userscript/step0-test.user.js
// ==/UserScript==

(function () {
  "use strict";

  // 1) Put your worker URL here (no trailing slash)
  const WORKER = "https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev";

  const results = {};
  if (WORKER.includes("YOUR-WORKER-NAME")) {
    alert("Chain Queue step 0: paste your worker URL into the WORKER line first.");
  }
  const box = document.createElement("div");
  box.style.cssText =
    "position:fixed;top:90px;left:12px;z-index:2147483647;background:#222;color:#ddd;" +
    "font:12px monospace;padding:10px 12px;border:1px solid #555;border-radius:6px;max-width:320px;";
  box.innerHTML = "<b>Chain Queue step 0</b><br>running tests...";
  document.body.appendChild(box);
  console.log("[ChainQueue step0] script loaded, worker =", WORKER);

  function show(name, ok, detail) {
    results[name] = { ok, detail };
    console.log("[ChainQueue step0]", name, ok ? "OK" : "FAIL", detail);
    box.innerHTML =
      "<b>Chain Queue step 0</b><br>" +
      Object.entries(results)
        .map(([k, v]) => (v.ok ? "&#9989; " : "&#10060; ") + k + (v.ok ? "" : " <small>(" + v.detail + ")</small>"))
        .join("<br>");
  }

  // Test A: plain fetch from the page (blocked if Torn's page security forbids outside hosts)
  fetch(WORKER + "/ping")
    .then((r) => r.json())
    .then((d) => show("A. page fetch", d.ok === true, "ok"))
    .catch((e) => show("A. page fetch", false, String(e.message || e)));

  // Test B: WebSocket from the page (best option for live updates)
  try {
    const ws = new WebSocket(WORKER.replace("https://", "wss://") + "/ws");
    const timer = setTimeout(() => show("B. websocket", false, "timeout 8s"), 8000);
    ws.onmessage = (ev) => {
      const d = JSON.parse(ev.data);
      if (d.hello) {
        ws.send("ping");
      } else if (d.echo === "ping") {
        clearTimeout(timer);
        show("B. websocket", true, "ok");
        ws.close();
      }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      show("B. websocket", false, "error (blocked or unreachable)");
    };
  } catch (e) {
    show("B. websocket", false, String(e.message || e));
  }

  // Test C: GM_xmlhttpRequest (Tampermonkey; goes around page security)
  if (typeof GM_xmlhttpRequest === "function") {
    GM_xmlhttpRequest({
      method: "POST",
      url: WORKER + "/echo",
      data: "hello",
      headers: { "Content-Type": "text/plain" },
      timeout: 8000,
      onload: (r) => {
        try {
          show("C. GM_xmlhttpRequest", JSON.parse(r.responseText).echo === "hello", "ok");
        } catch (e) {
          show("C. GM_xmlhttpRequest", false, "bad response");
        }
      },
      onerror: () => show("C. GM_xmlhttpRequest", false, "error"),
      ontimeout: () => show("C. GM_xmlhttpRequest", false, "timeout"),
    });
  } else {
    show("C. GM_xmlhttpRequest", false, "not available here");
  }

  // Test D: Torn PDA's own HTTP helper (only exists inside Torn PDA)
  if (typeof PDA_httpGet === "function") {
    Promise.resolve(PDA_httpGet(WORKER + "/ping"))
      .then((r) => {
        const text = r && (r.responseText || r.body || r);
        show("D. PDA_httpGet", JSON.parse(text).ok === true, "ok");
      })
      .catch((e) => show("D. PDA_httpGet", false, String(e.message || e)));
  } else {
    show("D. PDA_httpGet", false, "not in Torn PDA");
  }
})();
