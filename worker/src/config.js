// Chain Queue config. Sent to every script as data (never code).
// Change a value here, push to main, and every member gets it without a reinstall.
// Bump `version` on every change so scripts know to reload it.

export const CONFIG = {
  version: "2026-12-05.2",

  // Where CAT Script v3 keeps the member's API key in the page's localStorage (plain text).
  // Read once a day, only after the member clicked Accept. First match wins.
  catKeyStorage: ["cat_api_key_script", "cat_torn_api_key"],

  // CAT and Torn selectors, read from saved pages on 2026-12-05.
  selectors: {
    panelAnchor: ".faction-war",
    chainCount: ".chain-box-center-stat",
    chainTimer: ".chain-box-timeleft",
    bonusClaimRow: "#cat-bonus-claim-row",
    callButton: ".call-button[data-call-state]",
    myCall: ".call-button.my-call",
    calledTargetIdAttr: "data-cached-member-id",
    calledTargetNameAttr: "data-cached-member-name",
    callStateAttr: "data-call-state",
    enemyRow: "li.enemy[data-cat-uid][data-cat-status]",
    enemyIdAttr: "data-cat-uid",
    enemyOnlineAttr: "data-cat-status",
    enemyStatus: ".status",
    termedFlagText: "Termed: Yes",
    killFeedLine: ".cat-kf-line",
    killFeedTag: ".cat-kf-tag",
    killFeedThief: ".cat-kf-thief",
    killFeedVictim: ".cat-kf-victim",
    killFeedTarget: ".cat-kf-target",
    attacksRow: ".chain-attacks-list li",
    attacksNumber: ".attack-number",
    attacksNames: ".honor-text",
    attacksRespect: ".respect .value",
    attacksTime: ".time",
  },

  timings: {
    flickerAt: 70, // seconds left on the chain timer: card flickers + sound
    attackAt: 60, // slot owner starts the attack
    alarmAt: 30, // no hit yet: whole panel flashes red
    chainResetSeconds: 300, // a hit resets the timer to about 5:00 (to confirm in game)
    graceMs: 5000, // un-call grace: card keeps its spot this long with an empty target
    hitWaitMs: 6000, // after the chain count goes up, wait this long to learn who hit
    hitMatchMs: 15000, // a kill feed hit (no chain number) matches a chain hit this close in time
    afkAfterMisses: 2, // missed turns before the AFK tag
    staleChainMs: 600000, // no chain report for 10 min: resync the count without moving the queue
    idleWipeHours: 12, // nothing reported this long: the war is over, delete queue and hits
    pollWaitSeconds: 50, // Torn PDA long-poll: how long one request waits for news
    streamMaxSeconds: 600, // desktop stream: reconnect after this long
    heartbeatSeconds: 20, // desktop stream: keep-alive ping
    sessionHours: 24, // login token lifetime (the API key is checked once per day)
    reportTimerDriftSeconds: 3, // scripts resend the timer only when it drifts this much
  },

  slots: { min: 5, max: 10, buffer: 2 },

  // Enemy statuses that still allow a hit. Anything else switches the card to Outside.
  availableStatuses: ["Okay"],

  // If nobody can say who made a hit, count it as the slot owner's hit.
  unknownHitterIsOwner: true,

  roles: {
    fullControl: ["Leader", "Co-leader"],
  },

  styles: {
    normal: {},
    yourTurn: { animation: "flicker" },
    bonus: { border: "2px solid #d4a017", background: "#fff4cc" },
    autoSwitched: { border: "2px dashed #f08c00", badge: "switched" },
    taken: { background: "#e9ecef", color: "#868e96" },
    lost: { outline: "2px solid #e03131" },
    afk: { opacity: 0.45, badge: "AFK" },
    atRisk: { animation: "panelFlash", color: "#e03131" },
  },

  flags: {
    soundDefault: true,
    showEta: true,
  },
};
