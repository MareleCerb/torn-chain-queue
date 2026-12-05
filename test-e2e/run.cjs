// Browser test for userscript/chain-queue.user.js against a local worker and a fake Torn API.
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const fs = require("fs");
const SCRIPT = fs.readFileSync(process.argv[2], "utf8");
const LOCAL = "http://127.0.0.1:8787";
const WORKER = "https://torn-chain-queue.marelecerb.workers.dev";
const PAGE = `<html><head></head><body><div id="top">Torn</div><div class="faction-war">ENEMY LIST</div></body></html>`;
const out = (...a) => console.log(...a);
let failures = 0;
const check = (ok, label) => { out((ok ? "PASS " : "FAIL ") + label); if (!ok) failures++; };

// Fake Tampermonkey: GM_* functions. Requests go out from Node (like a real extension), so page CORS does not apply.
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
      window.__gmStreams[id] = { ctl, enc: new TextEncoder() };
      window.gmStream(id, { method: d.method, url: d.url, headers: d.headers });
      setTimeout(() => d.onloadstart && d.onloadstart({ response: rs }), 0);
      return { abort() { window.gmAbort(id); try { ctl.close(); } catch (e) {} } };
    }
    window.gmFetch({ method: d.method, url: d.url, headers: d.headers, data: d.data }).then(
      (r) => r.error ? d.onerror && d.onerror() : d.onload && d.onload(r));
    return { abort() {} };
  };
`;

async function newPage(browser, { catKey, pda } = {}) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const aborts = {};
  page.on("console", (m) => { if (/ChainQueue/.test(m.text())) out("   console:", m.text()); });
  await page.exposeFunction("gmFetch", async (d) => {
    try {
      const r = await fetch(d.url.replace(WORKER, LOCAL), { method: d.method, headers: d.headers, body: d.data });
      return { status: r.status, responseText: await r.text() };
    } catch (e) { return { error: String(e) }; }
  });
  await page.exposeFunction("gmAbort", (id) => { aborts[id] && aborts[id].abort(); });
  await page.exposeFunction("gmStream", async (id, d) => {
    const ac = new AbortController(); aborts[id] = ac;
    try {
      const r = await fetch(d.url.replace(WORKER, LOCAL), { method: d.method, headers: d.headers, signal: ac.signal });
      const dec = new TextDecoder();
      for await (const chunk of r.body) {
        const text = dec.decode(chunk, { stream: true });
        await page.evaluate(([id, t]) => { const s = window.__gmStreams[id]; s && s.ctl.enqueue(s.enc.encode(t)); }, [id, text]).catch(() => {});
      }
      await page.evaluate((id) => { try { window.__gmStreams[id].ctl.close(); } catch (e) {} }, id).catch(() => {});
    } catch (e) {}
  });
  await page.route("https://www.torn.com/**", (route) => route.fulfill({ contentType: "text/html", body: PAGE }));
  await page.addInitScript(SHIM(catKey, pda));
  await page.goto("https://www.torn.com/factions.php?step=your#/war/rank");
  await page.addScriptTag({ content: SCRIPT });
  return page;
}

const text = (page) => page.locator("#chain-queue").innerText();
async function waitText(page, re, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const t = await text(page).catch(() => ""); if (re.test(t)) return t; await page.waitForTimeout(250); }
  return await text(page).catch(() => "");
}
async function api(path, token, body) {
  const r = await fetch(LOCAL + path, { method: body ? "POST" : "GET", headers: token ? { Authorization: "Bearer " + token } : {}, body: body && JSON.stringify(body) });
  return r.json();
}

(async () => {
  const browser = await chromium.launch();

  out("--- 1. consent screen, nothing sent before Accept");
  const p = await newPage(browser, { catKey: "AAAAAAAAAAAAAAAA" });
  let t = await waitText(p, /Accept/);
  check(/reuse your CAT API key to check your faction/.test(t) && /Key access level/.test(t), "consent text + ToS table shown above the war list");
  check(await p.evaluate(() => document.querySelector("#chain-queue").nextElementSibling.className === "faction-war"), "panel sits right above .faction-war");
  await p.waitForTimeout(1500);
  check((await p.evaluate(() => window.__gmCount)) === 0, "zero requests before Accept");
  await p.screenshot({ path: "/tmp/cq-1-consent.png", clip: { x: 0, y: 0, width: 800, height: 330 } });

  out("--- 2. Accept: login with CAT key, live stream");
  await p.click("text=Accept");
  t = await waitText(p, /Connected as/);
  check(/Connected as Boss \(Leader\)/.test(t) && /live stream/.test(t), "logged in as Boss (Leader) over live stream");
  check(await p.evaluate(() => !JSON.stringify(window.GM_getValue("cq_session", {})).includes("AAAA")), "API key not stored by Chain Queue");

  out("--- 3. live update from another member");
  const kiwi = await api("/login", null, { key: "BBBBBBBBBBBBBBBB" });
  await api("/send", kiwi.token, { type: "chain", count: 217, timer: 180 });
  await api("/send", kiwi.token, { type: "join" });
  t = await waitText(p, /1 in queue/);
  check(/Chain 217/.test(t) && /1 in queue/.test(t), "Boss's panel updated live after KiwiGuy joined");

  out("--- 4. Settings (leader)");
  await p.click("text=Settings");
  t = await waitText(p, /Chain watchers/);
  check(!/\bLeader\b\n/.test(t.split("Chain watchers")[1]) && /Member/.test(t), "Settings lists member positions, not Leader");
  await p.check("input[value='Member']");
  await p.fill("#chain-queue textarea", "Hashul, Sk8trix");
  await p.click("#chain-queue button.cq-main");
  t = await waitText(p, /Saved\./);
  check(/Saved\./.test(t), "grants saved");
  await p.screenshot({ path: "/tmp/cq-2-settings.png", clip: { x: 0, y: 0, width: 800, height: 330 } });
  const kv = await api("/poll", kiwi.token);
  check(kv.you && kv.you.role === "watcher", "KiwiGuy (position Member) is now a Chain watcher");
  check(!kv.settings, "non-leaders do not get the Settings data");
  const forbidden = await api("/send", kiwi.token, { type: "settings", grants: { positions: [], names: [] } });
  check(forbidden.error === "forbidden", "a Chain watcher cannot change Settings");

  out("--- 5. Torn PDA: long-poll");
  const pda = await newPage(browser, { catKey: "BBBBBBBBBBBBBBBB", pda: true });
  await pda.click("text=Accept");
  t = await waitText(pda, /Connected as/);
  check(/long-poll/.test(t) && /Chain watcher/.test(t), "PDA connects with long-poll, sees its watcher role");
  await api("/send", kiwi.token, { type: "join" });
  t = await waitText(pda, /2 in queue/);
  check(/2 in queue/.test(t), "PDA panel updated through long-poll");

  out("--- 6. Not now, and missing CAT key");
  const off = await newPage(browser, { catKey: "AAAAAAAAAAAAAAAA" });
  await off.click("text=Not now");
  t = await waitText(off, /is off/);
  check(/Chain Queue is off/.test(t), "Not now turns the script off");
  await off.waitForTimeout(1000);
  check((await off.evaluate(() => window.__gmCount)) === 0, "still zero requests after Not now");
  const nokey = await newPage(browser, {});
  await nokey.click("text=Accept");
  t = await waitText(nokey, /needs the API key/);
  check(/needs the API key you set in CAT/.test(t), "clear message when CAT has no key");

  out("--- 7. collapse");
  await p.click("#chain-queue .cq-head");
  t = await text(p);
  check(!/Connected/.test(t) && /show/.test(t), "header click collapses the panel");

  await browser.close();
  out(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
})();
