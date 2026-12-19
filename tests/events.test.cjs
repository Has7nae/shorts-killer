const assert = require("node:assert/strict");
const test = require("node:test");
const SK = require("../core.js");
const events = require("../events.js");
const delivery = require("../delivery.js");
const limits = require("../limits.js");

const day = "2026-12-21";
const now = +new Date(day + "T12:00:00");
const all = channel => Object.fromEntries(Object.keys(events.labels).map(key => [key, channel]));
function fixture() {
  const journal = SK.migrate({}, day);
  journal.activeProfileId = "study";
  journal.config = SK.settings({ dailyLimit: 2, breakMinutes: 5, breakAfterCount: 2,
    scheduleEnabled: true, schedule: [{ days: [1], start: 724, end: 800 }],
    goals: { minutes: { enabled: true, startDate: "2026-12-20", start: 2, target: 1, days: 1 } } });
  Object.assign(SK.bucket(journal, day, "soft"), { views: 1, ms: 31000 });
  SK.bucket(journal, "2026-12-20", "observe").ms = 123456;
  journal.lastBreakUntil = now - 1000;
  journal.session = { startAt: now - 10000, lastAt: now - 500, ms: 6000, views: 1, until: 0 };
  return journal;
}

function harness(initial, allowed = true, send = async () => {}) {
  const store = structuredClone(initial);
  const site = [], system = [];
  const chrome = {
    tabs: { query: async () => [{ id: 1, active: true }, { id: 2 }],
      sendMessage: async (id, msg) => { site.push({ id, msg }); return true; } },
    permissions: { contains: async () => allowed },
    notifications: { getPermissionLevel: async () => allowed ? "granted" : "denied",
      create: async (id, msg) => system.push({ id, msg }) },
    runtime: { getURL: name => name }
  };
  const db = {
    get: async keys => structuredClone(Object.fromEntries([keys].flat().map(key => [key, store[key]]))),
    set: async patch => Object.assign(store, structuredClone(patch))
  };
  const run = () => delivery.create(chrome, db, [], { now: () => now, send });
  return { store, site, system, run };
}

test("six notice types can be disabled or delivered once through their chosen channel", async () => {
  assert.equal(events.settings().restored, "off");
  const kinds = Object.keys(events.labels).sort();
  for (const channel of ["off", "site", "system"]) {
    const h = harness({ journal: fixture(), notificationSettings: all(channel) });
    const active = h.run();
    await Promise.all([active.flush(), active.flush()]);
    await h.run().flush(); // Новый фоновой процесс, прежние отметки доставки.
    assert.deepEqual(h.site.map(item => item.msg.kind).sort(), channel === "site" ? kinds : []);
    assert.ok(h.site.every(item => item.id === 1));
    assert.deepEqual(h.system.map(item => item.msg.title).sort(),
      channel === "system" ? Object.values(events.labels).sort() : []);
    if (channel === "site") {
      assert.match(h.site.find(item => item.msg.kind === "weekly").msg.message, /2 мин 03 с/);
      assert.match(h.site.find(item => item.msg.kind === "daily").msg.message, /минуты или один ролик/);
    }
  }
});

test("warnings respect time thresholds and a permission refusal leaves site events working", async () => {
  const journal = fixture();
  const channels = events.settings({ daily: "system", restored: "site", schedule: "site" });
  assert.deepEqual(events.candidates(journal, now - 2 * 60000, channels).map(item => item.kind), ["daily"]);
  const h = harness({ journal, notificationSettings: channels }, false);
  await h.run().flush();
  assert.deepEqual(h.system, []);
  assert.deepEqual(h.site.map(item => item.msg.kind), ["restored", "schedule"]);
  assert.equal(SK.remaining(journal, day).views, 1);
});

test("the end notice survives a reset of the playback session", () => {
  const journal = fixture();
  journal.config = SK.settings({ dailyLimit: 0, breakMinutes: 1, breakAfterCount: 1 });
  journal.session.finish = "last";
  assert.ok(limits.boundary(journal, now, "last"));
  const end = now + 60000;
  assert.equal(journal.lastBreakUntil, end);
  assert.equal(limits.status(journal, end, "new"), null);
  assert.equal(journal.session.until, 0);
  const preferences = events.settings({ restored: "site" });
  assert.deepEqual(events.candidates(journal, end - 1, preferences), []);
  assert.deepEqual(events.candidates(journal, end, preferences).map(item => item.kind), ["restored"]);
});

test("weekly Telegram is independent, persists at most one attempt and keeps failures local", async () => {
  const journal = fixture();
  const telegram = { botToken: "123:test_token", chatId: "456", enabled: true, weekly: false };
  let requests = 0;
  const h = harness({ journal, telegram, notificationSettings: { weekly: "site" } }, true, async (account, text) => {
    requests++;
    assert.equal(account.chatId, "456");
    assert.match(text, /2026-12-14 — 2026-12-20/);
    throw new Error("offline");
  });
  await h.run().flush();
  assert.equal(h.site.length, 1);
  assert.equal(requests, 0);
  h.store.notificationSettings.weekly = "off";
  Object.assign(h.store.telegram, { weekly: true, weeklySince: day });
  await h.run().flush();
  assert.equal(requests, 0, "Before opt-in the completed week is ineligible");
  h.store.telegram.weeklySince = "2026-12-19";
  const active = h.run();
  await Promise.all([active.flush(), active.flush()]);
  await h.run().flush();
  assert.equal(h.site.length, 1);
  assert.equal(requests, 1);
  assert.equal(h.store.delivery.telegramStatus, "failed");
  h.store.telegram = { enabled: false };
  await h.run().flush();
  assert.equal(requests, 1);
});

test("Telegram uses the Bot API and sanitizes errors", async () => {
  const credentials = events.telegram({ botToken: "123:test_token", chatId: "456" });
  await events.sendTelegram(credentials, "Сводка", async (url, options) => {
    assert.equal(url, "https://api.telegram.org/bot123:test_token/sendMessage");
    assert.deepEqual(JSON.parse(options.body), { chat_id: "456", text: "Сводка" });
    return { ok: true, json: async () => ({ ok: true }) };
  });
  await assert.rejects(events.sendTelegram(credentials, "Сводка", async () => { throw Error("123:test_token"); }),
    error => !/test_token/.test(error.message));
});
