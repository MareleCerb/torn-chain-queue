// Shared helpers for the browser tests: fake Tampermonkey, fake sound device, a fake Torn page
// served for www.torn.com, and requests to the worker rerouted to the local one.
// Every request a page makes is counted in page.reqs (path -> count), for the budget test.
const LOCAL = "http://127.0.0.1:8787";
const WORKER = "https://torn-chain-queue.marelecerb.workers.dev";
const PAGE = `<html><head></head><body><div id="top">Torn</div><div id="cat-war-status-bar"><span>War:</span> <span>on</span></div><div class="faction-war">ENEMY LIST</div></body></html>`;

function makeHarness({ script, log }) {
  const SCRIPT = script;
  const out = log || ((...a) => console.log(...a));

// Fake Tampermonkey: GM_* functions. Requests go out from Node (like a real extension), so page CORS does not apply.
  // Fake sound device: counts every tone the script plays (frequency of each tone in window.__tones).
  const FAKE_AUDIO = `
    window.__tones = [];
    window.AudioContext = class {
      constructor() { this.state = "suspended"; this.currentTime = 0; this.destination = {}; }
      resume() { this.state = "running"; return Promise.resolve(); }
      createOscillator() {
        const o = { type: "", f: 0, connect() {}, stop() {} };
        o.frequency = { setValueAtTime: (f) => { o.f = f; } };
        o.start = () => window.__tones.push(o.f);
        return o;
      }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    };
  `;
  
  const SHIM = (catKey, pda) => `
    ${catKey ? `localStorage.setItem("cat_api_key_script", ${JSON.stringify(JSON.stringify(catKey))});` : ""}
    ${pda ? "window.PDA_httpGet = function(){};" : ""}
    const __gm = {}; window.__gmCount = 0; window.__gmStreams = {};
    window.GM_getValue = (k, d) => (k in __gm ? __gm[k] : d);
    window.GM_setValue = (k, v) => { __gm[k] = v; };
    window.GM_deleteValue = (k) => { delete __gm[k]; };
    window.GM_registerMenuCommand = () => {};
    window.GM_xmlhttpRequest = (d) => {
      window.__gmCount++;
      const id = Math.random().toString(36).slice(2);
      if (d.responseType === "stream") {
        let ctl; const rs = new ReadableStream({ start(c) { ctl = c; } });
        window.__gmStreams[id] = { ctl, enc: new TextEncoder(), onerror: d.onerror };
        window.gmStream(id, { method: d.method, url: d.url, headers: d.headers });
        setTimeout(() => d.onloadstart && d.onloadstart({ response: rs }), 0);
        return { abort() { window.gmAbort(id); try { ctl.close(); } catch (e) {} } };
      }
      window.gmFetch({ method: d.method, url: d.url, headers: d.headers, data: d.data }).then(
        (r) => r.error ? d.onerror && d.onerror() : d.onload && d.onload(r));
      return { abort() {} };
    };
  `;
  
  async function newPage(browser, { catKey, pda, html, hash, audio, context, closed } = {}) {
    const ctx = await browser.newContext(context || {});
    const page = await ctx.newPage();
    const aborts = {};
    // Every message the script sends to /send, for the reader checks.
    page.sent = [];
    page.reqs = {};
    const count = (url) => { const p = new URL(url).pathname; page.reqs[p] = (page.reqs[p] || 0) + 1; };
    page.on("console", (m) => { if (/ChainQueue/.test(m.text())) out("   console:", m.text()); });
    await page.exposeFunction("gmFetch", async (d) => {
      count(d.url);
      // page.limit = true: answer like Cloudflare does once the free plan is used up.
      if (page.limit) return { status: 429, responseText: "error code: 1027" };
      if (page.offline) return { error: "offline" };
      if (/\/send$/.test(d.url)) { try { page.sent.push(JSON.parse(d.data)); } catch (e) {} }
      try {
        const r = await fetch(d.url.replace(WORKER, LOCAL), { method: d.method, headers: d.headers, body: d.data });
        return { status: r.status, responseText: await r.text() };
      } catch (e) { return { error: String(e) }; }
    });
    await page.exposeFunction("gmAbort", (id) => { aborts[id] && aborts[id].abort(); });
    await page.exposeFunction("gmStream", async (id, d) => {
      const ac = new AbortController(); aborts[id] = ac;
      count(d.url);
      if (page.offline) {
        await page.evaluate((id) => { const s = window.__gmStreams[id]; if (s && s.onerror) s.onerror(); }, id).catch(() => {});
        return;
      }
      if (page.limit) {
        await page.evaluate(([id, t]) => { const s = window.__gmStreams[id]; s.ctl.enqueue(s.enc.encode(t)); s.ctl.close(); }, [id, "error code: 1027"]).catch(() => {});
        return;
      }
      try {
        const r = await fetch(d.url.replace(WORKER, LOCAL), { method: d.method, headers: d.headers, signal: ac.signal });
        const dec = new TextDecoder();
        for await (const chunk of r.body) {
          const text = dec.decode(chunk, { stream: true });
          await page.evaluate(([id, t]) => { const s = window.__gmStreams[id]; s && s.ctl.enqueue(s.enc.encode(t)); }, [id, text]).catch(() => {});
        }
        await page.evaluate((id) => { try { window.__gmStreams[id].ctl.close(); } catch (e) {} }, id).catch(() => {});
      } catch (e) {
        // Connection lost (worker restarted, network down): the script gets an error, like a real drop.
        // A stream the script aborted itself needs nothing.
        if (!ac.signal.aborted || page.offline) {
          await page.evaluate((id) => { const s = window.__gmStreams[id]; if (s && s.onerror) s.onerror(); }, id).catch(() => {});
        }
      }
    });
    // Network drop for this member: every request fails until goOnline().
    page.goOffline = async () => {
      page.offline = true;
      for (const ac of Object.values(aborts)) ac.abort();
    };
    page.goOnline = () => { page.offline = false; };
    // Closing the tab ends its requests, like a real browser.
    page.on("close", () => { for (const ac of Object.values(aborts)) ac.abort(); });
    await page.route("https://www.torn.com/**", (route) => route.fulfill({ contentType: "text/html", body: html || PAGE }));
    await page.addInitScript(SHIM(catKey, pda) + (audio ? FAKE_AUDIO : ""));
    await page.goto("https://www.torn.com/factions.php?step=your&type=1" + (hash || "#/war/rank"));
    await page.addScriptTag({ content: SCRIPT });
    // v1.0: the panel starts closed and does nothing until the member opens it. Open it, like a member would.
    // closed: true keeps it closed (for the "closed = off" checks).
    if (!closed) await openPanel(page);
    return page;
  }

  // Click the panel's header bar, like a member opening or closing it.
  async function openPanel(page) {
    await page.waitForSelector("#chain-queue .cq-head", { timeout: 10000 }).catch(() => {});
    const open = await page.evaluate(() => {
      const r = document.querySelector("#chain-queue");
      return !!r && r.classList.contains("cq-open");
    });
    if (!open) await page.click("#chain-queue .cq-head").catch(() => {});
  }
  async function closePanel(page) {
    const open = await page.evaluate(() => {
      const r = document.querySelector("#chain-queue");
      return !!r && r.classList.contains("cq-open");
    });
    if (open) await page.click("#chain-queue .cq-head").catch(() => {});
  }
  
  // What players see, plus the hidden details block (connection, role, readers) used by these checks.
  const text = (page) => page.evaluate(() => {
    const r = document.querySelector("#chain-queue");
    if (!r) return "";
    const d = r.querySelector("#cq-debug");
    return r.innerText + "\n" + (d ? d.textContent : "");
  });
  const seen = (page) => page.locator("#chain-queue").innerText();
  async function waitText(page, re, ms = 15000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { const t = await text(page).catch(() => ""); if (re.test(t)) return t; await page.waitForTimeout(250); }
    return await text(page).catch(() => "");
  }
  async function api(path, token, body) {
    const r = await fetch(LOCAL + path, { method: body ? "POST" : "GET", headers: { "X-CQ-Version": "99.0.0", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body && JSON.stringify(body) });
    return r.json();
  }

  return { newPage, openPanel, closePanel, text, seen, waitText, api, LOCAL, WORKER, PAGE };
}

module.exports = { makeHarness, LOCAL, WORKER, PAGE };
