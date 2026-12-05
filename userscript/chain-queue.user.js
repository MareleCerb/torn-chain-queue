// ==UserScript==
// @name         Chain Queue
// @namespace    chain-queue
// @version      0.2.0
// @description  Companion to CAT Script v3: a shared chain hit queue above the faction war list. Makes zero requests to torn.com.
// @author       MareleCerb
// @match        https://www.torn.com/factions.php*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @connect      torn-chain-queue.marelecerb.workers.dev
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/MareleCerb/torn-chain-queue/main/userscript/chain-queue.user.js
// @downloadURL  https://raw.githubusercontent.com/MareleCerb/torn-chain-queue/main/userscript/chain-queue.user.js
// ==/UserScript==

// Chain Queue is a thin client. All rules live in the worker.
// This script: asks for consent, logs in with CAT's key once a day, keeps a live link
// to the worker, and draws what the worker sends. It never clicks, never refreshes,
// never loads other pages and never sends a request to torn.com.

(function () {
  "use strict";

  const VERSION = "0.2.0";
  const TAG = "[ChainQueue]";

  // ---------- worker address (hardcoded and validated) ----------
  // Normalized so a typo can never turn it into a relative URL (which would hit torn.com).
  const WORKER_RAW = "https://torn-chain-queue.marelecerb.workers.dev";
  const WORKER = ("https://" + WORKER_RAW.trim().replace(/^https?:\/\//, "")).replace(/\/+$/, "");
  if (!/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.workers\.dev$/i.test(WORKER)) {
    console.warn(TAG, "invalid worker URL, stopping");
    return;
  }

  // Defaults until the worker config arrives.
  let config = {
    catKeyStorage: ["cat_api_key_script", "cat_torn_api_key"],
    timings: { pollWaitSeconds: 50 },
    selectors: { panelAnchor: ".faction-war" },
  };

  // ---------- storage (Tampermonkey storage, or a prefixed localStorage fallback) ----------
  const hasGM = typeof GM_getValue === "function" && typeof GM_setValue === "function";
  const store = {
    get(k, d) {
      try {
        if (hasGM) return GM_getValue("cq_" + k, d);
        const v = localStorage.getItem("chainqueue:" + k);
        return v == null ? d : JSON.parse(v);
      } catch {
        return d;
      }
    },
    set(k, v) {
      try {
        if (hasGM) GM_setValue("cq_" + k, v);
        else localStorage.setItem("chainqueue:" + k, JSON.stringify(v));
      } catch {
        // Storage full or blocked: nothing to do.
      }
    },
    del(k) {
      try {
        if (hasGM && typeof GM_deleteValue === "function") GM_deleteValue("cq_" + k);
        else localStorage.removeItem("chainqueue:" + k);
      } catch {
        // Ignore.
      }
    },
  };

  // ---------- HTTP to the worker only ----------
  function request(method, path, body, timeoutMs) {
    return new Promise((resolve, reject) => {
      const headers = { "Content-Type": "application/json" };
      const tok = store.get("session", null);
      if (tok && tok.token) headers.Authorization = "Bearer " + tok.token;
      GM_xmlhttpRequest({
        method,
        url: WORKER + path,
        headers,
        data: body == null ? undefined : JSON.stringify(body),
        timeout: timeoutMs || 15000,
        onload: (r) => {
          let data = null;
          try {
            data = JSON.parse(r.responseText);
          } catch {
            data = null;
          }
          resolve({ status: r.status, data });
        },
        onerror: () => reject(new Error("network")),
        ontimeout: () => reject(new Error("timeout")),
      });
    });
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- CAT's key (read only after consent, never stored by Chain Queue) ----------
  function readCatKey() {
    for (const name of config.catKeyStorage || []) {
      try {
        const raw = localStorage.getItem(name);
        const key = String(raw || "").replace(/"/g, "").trim();
        if (/^[A-Za-z0-9]{16}$/.test(key)) return key;
      } catch {
        // Not readable: try the next one.
      }
    }
    return null;
  }

  // ---------- login (once a day) ----------
  async function ensureSession() {
    const s = store.get("session", null);
    if (s && s.token && s.exp > Date.now() + 10 * 60 * 1000) return s;
    store.del("session");
    const key = readCatKey();
    if (!key) throw { code: "no_key" };
    const r = await request("POST", "/login", { key });
    if (!r.data || !r.data.ok) throw { code: (r.data && r.data.error) || "login_failed", detail: r.data && r.data.code };
    const session = { token: r.data.token, exp: r.data.exp, name: r.data.player.name, faction: r.data.faction };
    store.set("session", session);
    return session;
  }

  // ---------- live link: SSE stream on desktop, long-poll on Torn PDA ----------
  const isPDA = typeof PDA_httpGet === "function" || typeof window.flutter_inappwebview !== "undefined";

  const link = {
    active: false,
    mode: isPDA ? "poll" : "stream",
    req: null,
    version: null,
    backoff: 0,
    gen: 0,

    start() {
      if (this.active) return;
      this.active = true;
      this.gen += 1;
      loadConfig().then(() => this.loop(this.gen));
    },

    stop() {
      this.active = false;
      this.gen += 1;
      if (this.req && this.req.abort) this.req.abort();
      this.req = null;
    },

    async loop(gen) {
      while (this.active && gen === this.gen) {
        try {
          await ensureSession();
          if (ui.phase !== "live") ui.set("connecting");
          if (this.mode === "stream") await this.stream(gen);
          else await this.poll(gen);
          this.backoff = 0;
        } catch (e) {
          if (gen !== this.gen) return;
          if (e && e.code === "unauthorized") {
            store.del("session");
            continue;
          }
          if (e && e.code) {
            ui.set("error", e);
            if (["no_key", "torn_api", "no_faction", "bad_key"].includes(e.code)) {
              this.active = false;
              return;
            }
          }
          this.backoff = Math.min(30000, this.backoff ? this.backoff * 2 : 2000);
          await sleep(this.backoff);
        }
      }
    },

    // Desktop: one open stream, events pushed live. Falls back to long-poll if no event arrives.
    stream(gen) {
      return new Promise((resolve, reject) => {
        let gotEvent = false;
        let finished = false;
        const done = (err) => {
          if (finished) return;
          finished = true;
          clearTimeout(probe);
          if (err) reject(err);
          else resolve();
        };
        const probe = setTimeout(() => {
          if (!gotEvent) {
            console.warn(TAG, "stream gave no event, switching to long-poll");
            this.mode = "poll";
            if (this.req && this.req.abort) this.req.abort();
            done();
          }
        }, 12000);

        const tok = store.get("session", {});
        this.req = GM_xmlhttpRequest({
          method: "GET",
          url: WORKER + "/stream",
          headers: { Authorization: "Bearer " + tok.token },
          responseType: "stream",
          onloadstart: async (r) => {
            try {
              const reader = r.response.getReader();
              const dec = new TextDecoder();
              let buf = "";
              for (;;) {
                const { done: end, value } = await reader.read();
                if (end || gen !== this.gen) break;
                buf += dec.decode(value, { stream: true });
                // A JSON body instead of events means the worker refused the request.
                if (!gotEvent && buf.trimStart().startsWith("{")) {
                  try {
                    const err = JSON.parse(buf);
                    return done({ code: err.error || "stream_error" });
                  } catch {
                    continue;
                  }
                }
                let cut;
                while ((cut = buf.indexOf("\n\n")) >= 0) {
                  const block = buf.slice(0, cut);
                  buf = buf.slice(cut + 2);
                  const ev = parseSse(block);
                  if (!ev) continue;
                  gotEvent = true;
                  if (ev.event === "config") onConfig(ev.data.config);
                  if (ev.event === "state") onState(ev.data);
                }
              }
              done();
            } catch (e) {
              done(new Error("stream_read"));
            }
          },
          onerror: () => done(new Error("network")),
        });
      });
    },

    // Torn PDA: each request waits up to ~50 s for a change, then we ask again right away.
    async poll(gen) {
      const wait = (config.timings && config.timings.pollWaitSeconds) || 50;
      const q = this.version == null ? "" : "?since=" + this.version;
      const r = await request("GET", "/poll" + q, null, (wait + 20) * 1000);
      if (gen !== this.gen) return;
      if (r.status === 401) throw { code: "unauthorized" };
      if (!r.data) throw new Error("bad_poll");
      if (r.data.type === "state") onState(r.data);
    },
  };

  function parseSse(block) {
    let event = "message";
    const data = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trim());
    }
    if (!data.length) return null;
    try {
      return { event, data: JSON.parse(data.join("\n")) };
    } catch {
      return null;
    }
  }

  function onConfig(c) {
    if (c && typeof c === "object") config = c;
  }

  let lastState = null;
  function onState(st) {
    lastState = st;
    link.version = st.version;
    if (st.configVersion && config.version && st.configVersion !== config.version) loadConfig();
    ui.set("live");
  }

  async function loadConfig() {
    try {
      const r = await request("GET", "/config");
      if (r.data && r.data.config) onConfig(r.data.config);
    } catch {
      // Keep the current config.
    }
  }

  // Send one message to the worker (later steps use this for calls, chain, hits...).
  async function send(msg) {
    const r = await request("POST", "/send", msg);
    if (r.status === 401) store.del("session");
    return r.data || { ok: false, error: "network" };
  }

  // ---------- UI ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "onclick") el.addEventListener("click", v);
      else if (k === "style") el.style.cssText = v;
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }

  const css = `
#chain-queue{margin:8px 0;background:#1e1e1e;color:#ddd;border:1px solid #444;border-radius:6px;font:13px Arial,sans-serif}
#chain-queue .cq-head{display:flex;justify-content:space-between;align-items:center;padding:8px 12px;cursor:pointer;font-weight:bold;user-select:none}
#chain-queue .cq-body{padding:0 12px 12px}
#chain-queue table{border-collapse:collapse;margin:8px 0;width:100%}
#chain-queue td{border:1px solid #444;padding:4px 8px;vertical-align:top;color:#ddd;font:13px Arial,sans-serif}
#chain-queue td:first-child{color:#aaa;width:38%}
#chain-queue button{background:#333;color:#eee;border:1px solid #666;border-radius:4px;padding:5px 12px;margin:4px 6px 0 0;cursor:pointer}
#chain-queue button.cq-main{background:#2f6f3e;border-color:#3f8f50}
#chain-queue .cq-muted{color:#999;font-size:12px}
#chain-queue .cq-err{color:#ff8787}
#chain-queue label{display:block;margin:3px 0}
#chain-queue textarea{width:100%;min-height:48px;background:#111;color:#ddd;border:1px solid #555;border-radius:4px}
`;

  const ERRORS = {
    no_key: "Chain Queue needs the API key you set in CAT. Set it in CAT first, then reload this page.",
    bad_key: "The key saved in CAT does not look valid. Check it in CAT, then reload.",
    torn_api: "Torn refused the key saved in CAT. Check it in CAT, then reload.",
    torn_api_down: "Torn's API did not answer. Retrying...",
    no_faction: "You are not in a faction, so there is no queue to join.",
  };

  const ui = {
    root: null,
    phase: "idle",
    info: null,
    showSettings: false,

    mount() {
      const anchor = document.querySelector((config.selectors && config.selectors.panelAnchor) || ".faction-war");
      if (!anchor) return false;
      if (!this.root) {
        if (!document.getElementById("chain-queue-css")) document.head.append(h("style", { id: "chain-queue-css" }, css));
        this.root = h("div", { id: "chain-queue" });
        this.render();
      }
      if (this.root.nextElementSibling !== anchor) anchor.parentNode.insertBefore(this.root, anchor);
      return true;
    },

    set(phase, info) {
      this.phase = phase;
      this.info = info || null;
      this.render();
    },

    render() {
      if (!this.root) return;
      const collapsed = store.get("collapsed", false);
      const head = h(
        "div",
        { class: "cq-head", onclick: () => (store.set("collapsed", !collapsed), this.render()) },
        h("span", {}, "Chain Queue"),
        h("span", { class: "cq-muted" }, collapsed ? "show" : "hide")
      );
      this.root.replaceChildren(head);
      if (collapsed) return;
      this.root.append(h("div", { class: "cq-body" }, this.body()));
    },

    body() {
      const consent = store.get("consent", null);
      if (consent !== "accepted") return consent === "declined" ? this.off() : this.consent();
      switch (this.phase) {
        case "error": {
          const code = this.info && this.info.code;
          const msg = ERRORS[code] || "Something went wrong (" + (code || "unknown") + "). Retrying...";
          return [h("div", { class: "cq-err" }, msg)];
        }
        case "live":
          return this.live();
        default:
          return [h("div", { class: "cq-muted" }, "Connecting...")];
      }
    },

    consent() {
      const rows = [
        ["Data storage", "Temporary: queue and hit history kept for the war only, deleted when it ends"],
        ["Data sharing", "Faction: visible to faction members using Chain Queue"],
        ["Purpose of use", "Competitive advantage: chain coordination during faction wars"],
        ["Key storage and sharing", "Not stored, not shared. Used once a day to verify faction and position"],
        ["Key access level", "Public"],
      ];
      return [
        h("div", {}, "Chain Queue will reuse your CAT API key once a day to check your faction and position. Never stored."),
        h("table", {}, rows.map(([a, b]) => h("tr", {}, h("td", {}, a), h("td", {}, b)))),
        h("button", { class: "cq-main", onclick: () => accept() }, "Accept"),
        h("button", { onclick: () => decline() }, "Not now"),
      ];
    },

    off() {
      return [
        h("span", { class: "cq-muted" }, "Chain Queue is off. "),
        h("button", { onclick: () => (store.del("consent"), this.render()) }, "Turn on"),
      ];
    },

    // Step 2 status view. Step 4 replaces this with the queue cards.
    live() {
      const st = lastState;
      const s = store.get("session", {});
      const you = (st && st.you) || {};
      const roleName = { leader: "Leader", watcher: "Chain watcher", member: "Member" }[you.role] || "Member";
      const out = [
        h("div", {}, "Connected as ", h("b", {}, you.name || s.name || "?"), " (" + roleName + ")"),
        h(
          "div",
          { class: "cq-muted" },
          st && st.chain && st.chain.count != null ? "Chain " + st.chain.count + ". " : "Waiting for chain data. ",
          (st ? st.queued : 0) + " in queue. Link: " + (link.mode === "stream" ? "live stream" : "long-poll") + ". v" + VERSION
        ),
      ];
      if (st && st.settings) {
        const toggle = () => {
          this.showSettings = !this.showSettings;
          this.settingsEl = null;
          this.render();
        };
        out.push(h("button", { onclick: toggle }, "Settings"));
        // Built once when opened, then kept as is: live updates must not wipe what the leader is typing.
        if (this.showSettings) {
          if (!this.settingsEl) this.settingsEl = this.settings(st.settings);
          out.push(this.settingsEl);
        }
      } else {
        this.showSettings = false;
        this.settingsEl = null;
      }
      return out;
    },

    // Leader and Co-leader only: who gets Chain watcher powers.
    settings(set) {
      const granted = new Set(set.grants.positions);
      // Leader and Co-leader already have full control: no need to offer them.
      const full = (config.roles && config.roles.fullControl) || ["Leader", "Co-leader"];
      const positions = [...new Set([...set.positions, ...set.grants.positions])].filter((p) => !full.includes(p)).sort();
      const boxes = positions.map((p) => {
        const box = h("input", { type: "checkbox", value: p });
        box.checked = granted.has(p);
        return h("label", {}, box, " " + p);
      });
      const names = h("textarea", { placeholder: "Player names, separated by commas" });
      names.value = set.grants.names.join(", ");
      const status = h("div", { class: "cq-muted" });
      const save = async () => {
        status.textContent = "Saving...";
        const r = await send({
          type: "settings",
          grants: {
            positions: boxes.map((l) => l.querySelector("input")).filter((b) => b.checked).map((b) => b.value),
            names: names.value.split(",").map((x) => x.trim()).filter(Boolean),
          },
        });
        status.textContent = r.ok ? "Saved." : "Not saved (" + r.error + ").";
      };
      return h(
        "div",
        { style: "margin-top:8px;padding-top:8px;border-top:1px solid #444" },
        h("b", {}, "Chain watchers"),
        h("div", { class: "cq-muted" }, "By position (positions of members who logged in to Chain Queue):"),
        boxes.length ? boxes : h("div", { class: "cq-muted" }, "No positions yet."),
        h("div", { class: "cq-muted", style: "margin-top:6px" }, "By name:"),
        names,
        h("button", { class: "cq-main", onclick: save }, "Save"),
        status
      );
    },
  };

  function accept() {
    store.set("consent", "accepted");
    ui.render();
    if (onWarPage()) link.start();
  }

  function decline() {
    store.set("consent", "declined");
    link.stop();
    ui.render();
  }

  // ---------- start: only on the war page, re-attach when Torn rebuilds it ----------
  function onWarPage() {
    return /#\/war\//.test(location.hash) || !!document.querySelector(".faction-war");
  }

  function tick() {
    const mounted = onWarPage() && ui.mount();
    const wanted = mounted && store.get("consent", null) === "accepted";
    if (wanted && !link.active) link.start();
    if (!wanted && link.active) link.stop();
  }

  if (typeof GM_registerMenuCommand === "function") {
    GM_registerMenuCommand("Chain Queue: show consent again", () => {
      store.del("consent");
      store.del("session");
      link.stop();
      ui.render();
    });
  }

  // Nothing is sent anywhere until the member clicks Accept.
  new MutationObserver(tick).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("hashchange", tick);
  tick();
  console.log(TAG, "v" + VERSION, "loaded,", isPDA ? "Torn PDA (long-poll)" : "desktop (stream)");
})();
