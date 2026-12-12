// Section 19 of run.cjs (v0.9.4): phone layout, drag handle, no hover labels, reorder animation, redraw bug.
// Faction 99000: Thumb (Leader) and Finger (Member), on the saved player list page (5 CAT calls).
module.exports = async ({ browser, newPage, waitText, api, check, out, FIX }) => {
  // v0.9.7: no enemy in hospital here, so no card waits for its target: this section checks the phone layout and buttons.
  const html = FIX("war-rank.html").replace(/status left hospital/g, "status left okay");
  const PHONE = { viewport: { width: 360, height: 740 }, hasTouch: true };
  const ids = (p) => p.evaluate(() => [...document.querySelectorAll("#chain-queue .cq-card[data-id]")].map((e) => e.dataset.id));
  const until = async (p, fn, arg, ms = 6000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await p.evaluate(fn, arg)) return true; await p.waitForTimeout(40); }
    return false;
  };
  const orderIs = (p, want) => until(p, (w) => [...document.querySelectorAll("#chain-queue .cq-card[data-id]")].map((e) => e.dataset.id).join() === w, want.join());
  const card = (p, id) => p.locator(`#chain-queue .cq-card[data-id="${id}"]`);
  const tap = (p, id) => card(p, id).locator(".cq-eta, .cq-num").first().tap();
  const opened = (p) => p.evaluate(() => [...document.querySelectorAll("#chain-queue .cq-opened")].map((e) => e.dataset.id).join());
  const moves = (p) => p.sent.filter((m) => m.action === "reorder").length;

  // ---------- the pages ----------
  const ph = await newPage(browser, { catKey: "QQQQQQQQQQQQQQQQ", pda: true, html, context: PHONE });
  await ph.click("text=Accept");
  await waitText(ph, /5 in queue/);
  const boss = await api("/login", null, { key: "QQQQQQQQQQQQQQQQ" });
  const member = await api("/login", null, { key: "RRRRRRRRRRRRRRRR" });
  const move = (slotId, toIndex) => api("/send", boss.token, { type: "admin", action: "reorder", slotId, toIndex });
  await api("/send", member.token, { type: "join" });
  await waitText(ph, /6 in queue/);

  await ph.addStyleTag({ content: "body{margin:0;background:#191919} body:not(.dark-mode){background:#f2f2f2}" });
  // ---------- 1. layout ----------
  for (const width of [320, 360, 390, 430]) {
    for (const dark of [true, false]) {
      await ph.setViewportSize({ width, height: 740 });
      await ph.evaluate((d) => document.body.classList.toggle("dark-mode", d), dark);
      const spots = [];
      for (const id of await ids(ph)) {
        if ((await opened(ph)) !== id) await tap(ph, id);
        await until(ph, (i) => !!document.querySelector(`.cq-opened[data-id="${i}"]`), id);
        spots.push(await card(ph, id).evaluate((c) => {
          const r = c.getBoundingClientRect();
          return [...c.querySelectorAll(".cq-more button, .cq-more select")].map((b) => { const q = b.getBoundingClientRect(); return [q.left - r.left, r.bottom - q.bottom, q.width].map(Math.round).join("/"); }).join(" ");
        }));
      }
      const oneLine = await ph.evaluate(() => [...document.querySelectorAll("#chain-queue .cq-tcard:not(.cq-opened) .cq-line")].every((e) => e.getBoundingClientRect().height <= 46));
      await ph.click("#chain-queue .cq-settings-btn");
      const bad = await ph.evaluate(() => {
        const root = document.querySelector("#chain-queue");
        const R = root.getBoundingClientRect();
        const bad = [];
        if (R.right > innerWidth + 1) bad.push("panel wider than the screen " + R.right);
        for (const e of root.querySelectorAll("*")) {
          const q = e.getBoundingClientRect();
          if (q.width && (q.right > R.right + 1 || q.left < R.left - 1)) bad.push("overflow " + e.className);
        }
        for (const e of root.querySelectorAll("button,[role=button],.cq-plus,label,input[type=range]")) {
          const q = e.getBoundingClientRect();
          if (q.width < 44 || q.height < 44) bad.push("small " + e.className + " " + e.textContent.slice(0, 15) + " " + Math.round(q.width) + "x" + Math.round(q.height));
        }
        for (const e of root.querySelectorAll("input[type=text],select,textarea")) if (parseFloat(getComputedStyle(e).fontSize) < 16) bad.push("small text " + e.className);
        if (root.querySelector("[title]")) bad.push("title on " + root.querySelector("[title]").className);
        return bad;
      });
      check(!bad.length, `phone ${width} px ${dark ? "dark" : "light"}: nothing overflows, big buttons and text, no hover label, Settings and Who's on too (${bad.slice(0, 4).join("; ")})`);
      check(new Set(spots).size === 1 && spots[0].split(" ").length === 5 && oneLine, `phone ${width} px ${dark ? "dark" : "light"}: same buttons in the same place on all ${spots.length} cards, names on one line (${[...new Set(spots)].join(" // ")}, ${oneLine})`);
      await ph.click("#chain-queue .cq-settings-btn");
      if (dark || width === 360) await ph.locator("#chain-queue").screenshot({ path: `/tmp/cq-19-${width}-${dark ? "dark" : "light"}.png` });
    }
  }
  await ph.setViewportSize({ width: 360, height: 740 });
  await ph.evaluate(() => document.body.classList.add("dark-mode"));
  const co = await newPage(browser, { catKey: "RRRRRRRRRRRRRRRR", html, context: { ...PHONE, isMobile: true } });
  await co.click("text=Accept");
  await waitText(co, /Connected as Finger/);
  check(await co.evaluate(() => document.querySelector("#chain-queue").classList.contains("cq-touch")), "a finger device without Torn PDA gets the phone layout too");
  const opensFor = await co.evaluate(() => [...document.querySelectorAll("#chain-queue .cq-opens")].map((e) => e.innerText).join("|"));
  check(/^[^|]*Finger[^|]*$/.test(opensFor) && (await co.locator(".cq-handle").count()) === 0, "a member opens only their own card, and has no drag handle");
  await co.close();

  // ---------- 3. tap a card ----------
  let q = await ids(ph);
  if (await opened(ph)) await tap(ph, await opened(ph));
  await ph.waitForTimeout(100);
  check((await opened(ph)) === "", "tap the open card: it closes");
  await tap(ph, q[0]);
  await tap(ph, q[3]);
  check((await opened(ph)) === q[3], "one card open at a time");
  await api("/send", member.token, { type: "join" });
  await waitText(ph, /7 in queue/);
  check((await opened(ph)) === q[3], "the open card stays open through a live update");
  const up = () => card(ph, q[3]).locator("button", { hasText: "Move up" });
  // Three taps as fast as they come, the third one before the first is even back.
  await ph.evaluate((id) => {
    for (let i = 0; i < 3; i++) [...document.querySelectorAll(`.cq-card[data-id="${id}"] button`)].find((b) => /Move up/.test(b.textContent)).click();
  }, q[3]);
  let all = await ids(ph);
  check(await orderIs(ph, [q[3], q[0], q[1], q[2], ...all.filter((x) => !q.slice(0, 4).includes(x))]), "Move up three times in a row: three places up");
  check((await opened(ph)) === q[3], "and the card is still open");
  check(await up().isDisabled() && await card(ph, q[3]).locator("button", { hasText: "Move to top" }).isDisabled(), "first card: Move up and Move to top are off, still visible");
  all = await ids(ph);
  const lastId = all[all.length - 1];
  await tap(ph, lastId);
  check(await card(ph, lastId).locator("button", { hasText: "Move down" }).isDisabled(), "last card: Move down is off");
  await card(ph, lastId).locator("button", { hasText: "Move to top" }).tap();
  check(await orderIs(ph, [lastId, ...all.slice(0, -1)]), "Move to top");
  const rm = card(ph, lastId).locator("button.cq-x");
  await rm.tap();
  check((await ids(ph)).includes(lastId) && /Remove\?/.test(await rm.innerText()), "Remove asks for a second tap");
  await card(ph, lastId).locator("button.cq-x").tap();
  check(await orderIs(ph, all.slice(0, -1)), "second tap removes the card");
  check((await opened(ph)) === "", "the card left the queue: nothing open");
  const link = ph.locator("#chain-queue .cq-tgt a").first();
  await ph.evaluate(() => document.addEventListener("click", (e) => { if (e.target.closest("a")) { e.preventDefault(); window.__link = true; } }));
  await link.tap();
  check((await ph.evaluate(() => window.__link)) && (await opened(ph)) === "", "a tap on the target's name follows the link and does not open the card");

  // ---------- 4. drag handle ----------
  const cdp = await ph.context().newCDPSession(ph);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y }] });
  const grab = async (id) => {
    await card(ph, id).locator(".cq-handle").scrollIntoViewIfNeeded();
    const b = await card(ph, id).locator(".cq-handle").boundingBox();
    const at = { x: b.x + 22, y: b.y + 22 };
    await touch("touchStart", at.x, at.y);
    return at;
  };
  const centre = (id) => ph.evaluate((i) => { const r = document.querySelector(`.cq-card[data-id="${i}"]`).getBoundingClientRect(); return r.top + r.height / 2; }, id);
  const slideTo = async (from, y) => { for (let k = 1; k <= 6; k++) await touch("touchMove", from.x, from.y + ((y - from.y) * k) / 6); };
  await ph.evaluate(() => document.querySelector("#chain-queue").scrollIntoView());

  q = await ids(ph);
  let n0 = moves(ph);
  let at = await grab(q[0]);
  let y2 = (await centre(q[2])) + 8;
  const s0 = await ph.evaluate(() => scrollY);
  await slideTo(at, y2);
  const mid = await ph.evaluate((i) => ({ lift: document.querySelector(`.cq-card[data-id="${i[0]}"]`).style.transform, room: document.querySelector(`.cq-card[data-id="${i[1]}"]`).style.transform, sy: scrollY }), q);
  check(/translateY\([1-9]/.test(mid.lift) && /translateY\(-/.test(mid.room) && mid.sy === s0, "the card follows the finger, the others make room, the page does not scroll");
  check(moves(ph) === n0, "nothing is sent during the drag");
  await touch("touchEnd");
  check(await orderIs(ph, [q[1], q[2], q[0], ...q.slice(3)]) && moves(ph) === n0 + 1, "drop: the order changes, one message sent");

  // A live update during the drag waits, then shows.
  q = await ids(ph);
  n0 = moves(ph);
  at = await grab(q[2]);
  y2 = (await centre(q[0])) - 8;
  await slideTo(at, y2);
  await api("/send", member.token, { type: "join" });
  await ph.waitForTimeout(900);
  check((await ids(ph)).length === q.length, "a live update waits during the drag");
  await touch("touchEnd");
  check(await until(ph, (w) => { const l = [...document.querySelectorAll("#chain-queue .cq-card[data-id]")].map((e) => e.dataset.id); return l.length === w.n && l[0] === w.id; }, { n: q.length + 1, id: q[2] }), "and shows right after the drop, with the move (" + q.join() + " to " + (await ids(ph)).join() + ")");

  // The worker refuses.
  q = await ids(ph);
  at = await grab(q[0]);
  y2 = (await centre(q[2])) + 8;
  await slideTo(at, y2);
  await ph.evaluate(() => {
    const real = window.GM_xmlhttpRequest;
    window.GM_xmlhttpRequest = (d) => {
      if (!/\/send$/.test(d.url)) return real(d);
      window.GM_xmlhttpRequest = real;
      setTimeout(() => d.onload({ status: 400, responseText: '{"ok":false,"error":"bad_reorder"}' }), 50);
      return { abort() {} };
    };
  });
  await touch("touchEnd");
  check(await until(ph, () => /Cannot move that card/.test(document.querySelector("#chain-queue").innerText)), "refused drop: the usual error shows");
  check(await orderIs(ph, q), "refused drop: the card goes back");

  // Leaving the page cancels the drag.
  n0 = moves(ph);
  at = await grab(q[0]);
  y2 = (await centre(q[2])) + 8;
  await slideTo(at, y2);
  await ph.evaluate(() => {
    window.__hidden = true;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (window.__hidden ? "hidden" : "visible") });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await touch("touchEnd");
  await ph.waitForTimeout(300);
  await ph.evaluate(() => { window.__hidden = false; document.dispatchEvent(new Event("visibilitychange")); });
  await waitText(ph, /in queue/);
  check((await orderIs(ph, q)) && moves(ph) === n0, "leaving the page cancels the drag, nothing sent");
  check((await ph.evaluate(() => document.querySelectorAll("#chain-queue .cq-dragged").length)) === 0, "and the card is let go");

  // Near the bottom of the screen the page scrolls.
  await ph.setViewportSize({ width: 360, height: 420 });
  await ph.evaluate((i) => document.querySelector(`.cq-card[data-id="${i}"]`).scrollIntoView({ block: "center" }), q[0]);
  at = await grab(q[0]);
  const sA = await ph.evaluate(() => scrollY);
  await slideTo(at, 412);
  await ph.waitForTimeout(500);
  const sB = await ph.evaluate(() => scrollY);
  check(sB > sA, `dragging near the bottom scrolls the page (${sA} to ${sB})`);
  await touch("touchCancel");
  await ph.waitForTimeout(400);
  check((await orderIs(ph, q)), "a cancelled touch moves nothing");
  check(await ph.evaluate(() => getComputedStyle(document.querySelector(".cq-handle")).touchAction === "none" && getComputedStyle(document.querySelector(".cq-line")).touchAction === "auto"), "only the handle stops the page from scrolling");
  await ph.setViewportSize(PHONE.viewport);

  // ---------- 6. slide and glow ----------
  const pc = await newPage(browser, { catKey: "RRRRRRRRRRRRRRRR", html });
  const rec = () => {
    window.__anim = [];
    const real = Element.prototype.animate;
    Element.prototype.animate = function (f, o) {
      const a = real.call(this, f, o);
      setTimeout(() => window.__anim.push({ what: a.id, id: this.dataset.id, dy: (f[0].transform || "").match(/-?[\d.]+/), ms: o.duration, flicker: this.classList.contains("cq-turn") }));
      return a;
    };
  };
  await pc.evaluate(rec);
  await ph.evaluate(rec);
  const anim = async (p) => { await p.waitForTimeout(1500); return p.evaluate(() => window.__anim.splice(0)); };
  const slides = (l) => l.filter((a) => a.what === "cq-slide");
  const glows = (l) => [...new Set(l.filter((a) => a.what === "cq-glow").map((a) => a.id))].join();
  await pc.click("text=Accept");
  await waitText(pc, /Connected as Finger/);
  check((await anim(pc)).length === 0, "first draw: no slide, no glow");
  q = await ids(pc);
  await anim(ph);
  await move(q[0], 2);
  await orderIs(pc, [q[1], q[2], q[0], ...q.slice(3)]);
  let [a1, a2] = [await anim(pc), await anim(ph)];
  check(new Set(slides(a1).map((x) => x.id)).size === 3 && slides(a1).every((x) => x.ms <= 300), "another player's move slides the 3 cards on a PC (" + slides(a1).length + ")");
  check(new Set(slides(a2).map((x) => x.id)).size === 3, "and on a phone");
  check(glows(a1) === q[0] && glows(a2) === q[0], "only the moved card glows, for both");
  await api("/send", member.token, { type: "join" });
  check((await anim(pc)).length === 0, "a card added: no slide, no glow");
  // Away while the order changes, then back.
  const look = (p, on) => p.evaluate((o) => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (o ? "visible" : "hidden") }); document.dispatchEvent(new Event("visibilitychange")); }, on);
  await look(pc, false);
  await move(q[0], 0);
  await pc.waitForTimeout(400);
  await look(pc, true);
  check((await orderIs(pc, [q[0], q[1], q[2], ...(await ids(ph)).slice(3)])) && (await anim(pc)).length === 0, "back from a pause: no slide, no glow");
  await pc.emulateMedia({ reducedMotion: "reduce" });
  await move(q[2], 0);
  a1 = await anim(pc);
  check(slides(a1).length === 0 && glows(a1) === q[2], "reduced motion: no slide, the gold still shows");
  await pc.emulateMedia({ reducedMotion: "no-preference" });
  // 1:10 flicker and red flash during a slide.
  await pc.evaluate(() => { document.querySelector(".chain-box-timeleft").textContent = "00:20"; });
  await until(pc, () => document.querySelector("#chain-queue").classList.contains("cq-risk"));
  await move(q[2], 1);
  let both = false;
  for (let k = 0; k < 60 && !both; k++) {
    both = await pc.evaluate(() => {
      const c = document.querySelector('#chain-queue .cq-card[data-i="0"]');
      return c.getAnimations().some((a) => a.id === "cq-slide") && c.getAnimations().some((a) => a.animationName === "cq-flicker") && document.querySelector("#chain-queue").getAnimations().some((a) => a.animationName === "cq-risk");
    });
    await pc.waitForTimeout(15);
  }
  check(both, "the flicker and the red flash keep going during a slide");
  check((await pc.locator("#chain-queue [title]").count()) > 0 && !(await pc.evaluate(() => document.querySelector("#chain-queue").classList.contains("cq-touch"))), "PC keeps its own layout and hover labels");
  await pc.close();

  // ---------- 7. redraw bug ----------
  const typing = await newPage(browser, { catKey: "QQQQQQQQQQQQQQQQ", html });
  await typing.click("text=Accept");
  await waitText(typing, /Connected as Thumb/);
  await typing.waitForTimeout(600);
  q = await ids(ph);
  await typing.locator("#chain-queue .cq-add-open").click();
  await typing.locator("#chain-queue .cq-add-input").click();
  await typing.keyboard.type("Hash");
  await move(q[0], 2);
  await typing.waitForTimeout(1200);
  const owners = (p) => p.evaluate(() => [...document.querySelectorAll("#chain-queue .cq-owner")].map((e) => e.textContent.replace(" (you)", "")).join());
  check((await orderIs(ph, [q[1], q[2], q[0], ...q.slice(3)])) && (await owners(typing)) === (await owners(ph)), "the name box has focus, another player reorders: the cards update");
  await typing.keyboard.type("ul");
  check((await typing.evaluate(() => document.activeElement.value)) === "Hashul", "and the typed text and the focus are still there");
  // Same with a target dropdown: its own card updates around it.
  await typing.locator("#chain-queue .cq-card select").first().focus();
  await typing.evaluate(() => { document.activeElement.dataset.mark = "1"; });
  await move(q[1], 1);
  check(await until(typing, () => document.activeElement.dataset.mark === "1" && document.activeElement.closest(".cq-card").dataset.i === "1"), "an open dropdown stays open while its card moves");
  // Settings: text box and slider.
  await typing.click("#chain-queue .cq-settings-btn");
  await typing.locator("#chain-queue textarea.cq-names").click();
  await typing.keyboard.type("Abc");
  q = await ids(typing);
  await move(q[0], 1);
  check(await orderIs(typing, [q[1], q[0], ...q.slice(2)]), "typing in Settings: the cards update");
  check((await typing.evaluate(() => document.activeElement.value)).endsWith("Abc"), "and the Settings text stays");
  await typing.close();
  await ph.close();
};
