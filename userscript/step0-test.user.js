// ==UserScript==
// @name         Chain Queue - Step 0 connection test
// @namespace    chain-queue
// @version      0.0.6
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

  // Worker address. Normalized so a missing https:// or a trailing slash
  // can never turn it into a relative URL (which would hit torn.com instead).
  const WORKER_RAW = "https://torn-chain-queue.marelecerb.workers.dev";
  const WORKER = ("https://" + WORKER_RAW.trim().replace(/^https?:\/\//, "")).replace(/\/+$/, "");
  if (!/^https:\/\/[a-z0-9.-]+\.workers\.dev$/i.test(WORKER)) {
    console.warn("[ChainQueue step0] invalid worker URL, stopping:", WORKER);
    return;
  }

  const results = {};
  const box = document.createElement("div");
  box.id = "chain-queue-step0";
  box.style.cssText =
    "margin:8px 0;background:#222;color:#ddd;font:12px monospace;" +
    "padding:10px 12px;border:1px solid #555;border-radius:6px;";
  box.innerHTML = "<b>Chain Queue step 0</b><br>running tests...";
  console.log("[ChainQueue step0] script loaded, worker =", WORKER);

  // Sit right above the war player lists (.faction-war). Torn builds the page late
  // and rebuilds it on tab changes, so keep watching and re-attach when needed.
  function mount() {
    const anchor = document.querySelector(".faction-war");
    if (anchor && box.nextElementSibling !== anchor) {
      anchor.parentNode.insertBefore(box, anchor);
    }
  }
  new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
  mount();

  function show(name, ok, detail) {
    results[name] = { ok, detail };
    console.log("[ChainQueue step0]", name, ok ? "OK" : "FAIL", detail);
    box.innerHTML =
      "<b>Chain Queue step 0</b> <small>(" + WORKER + ")</small><br>" +
      Object.entries(results)
        .map(([k, v]) => (v.ok ? "&#9989; " : "&#10060; ") + k + (v.ok ? "" : " <small>(" + v.detail + ")</small>"))
        .join("<br>");
  }

  // Test A: plain fetch from the page (blocked if Torn's page security forbids outside hosts)
  fetch(WORKER + "/ping")
    .then(async (r) => {
      const text = await r.text();
      try {
        show("A. page fetch", JSON.parse(text).ok === true, "ok");
      } catch (e) {
        show("A. page fetch", false, "HTTP " + r.status + ", got: " + text.slice(0, 80).replace(/</g, "&lt;"));
      }
    })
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
          show("C. GM_xmlhttpRequest", false, "HTTP " + r.status + ", got: " + String(r.responseText).slice(0, 80).replace(/</g, "&lt;"));
        }
      },
      onerror: () => show("C. GM_xmlhttpRequest", false, "error"),
      ontimeout: () => show("C. GM_xmlhttpRequest", false, "timeout"),
    });
  } else {
    show("C. GM_xmlhttpRequest", false, "not available here");
  }

  // Test E: live push through GM_xmlhttpRequest streaming (Server-Sent Events).
  // Passes only if events arrive spread over time (real streaming, not one buffered blob).
  if (typeof GM_xmlhttpRequest === "function") {
    const arrivals = [];
    const timer = setTimeout(() => show("E. GM stream (live push)", false, "timeout, got " + arrivals.length + " events"), 12000);
    GM_xmlhttpRequest({
      method: "GET",
      url: WORKER + "/stream",
      responseType: "stream",
      onloadstart: async (r) => {
        try {
          const reader = r.response.getReader();
          const dec = new TextDecoder();
          let buf = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let cut;
            while ((cut = buf.indexOf("\n\n")) >= 0) {
              buf = buf.slice(cut + 2);
              arrivals.push(Date.now());
            }
            if (arrivals.length >= 5) break; // judge on the 5th event, don't wait for stream end
          }
          clearTimeout(timer);
          const spread = arrivals.length ? arrivals.at(-1) - arrivals[0] : 0;
          show("E. GM stream (live push)", arrivals.length === 5 && spread >= 2500,
            arrivals.length + " events over " + spread + " ms");
        } catch (e) {
          clearTimeout(timer);
          show("E. GM stream (live push)", false, String(e.message || e));
        }
      },
      onerror: () => { clearTimeout(timer); show("E. GM stream (live push)", false, "error"); },
    });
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
