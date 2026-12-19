const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const SK = require("../core.js");
const SKProfiles = require("../profiles.js");
const SKLimits = require("../limits.js");
const SKAnalytics = require("../analytics.js");
const SKEvents = require("../events.js");
const SKBackup = require("../backup.js");
const day = "2026-12-18";
const fresh = () => SK.migrate({}, day);
const noon = date => +new Date(date + "T12:00:00");

test("theme defaults to system and can change under a strict lock without resetting usage", () => {
  const s = fresh();
  assert.equal(s.config.theme, "system");
  SK.configure(s, { strictLimit: true, dailyLimit: 1 }, day);
  SK.decide(s, day, "allow");
  SK.record(s, "soft", noon(day) - 3000, noon(day), "strict", noon(day));
  for (const theme of ["dark", "light", "system"]) {
    SK.configure(s, { theme }, day);
    assert.equal(s.config.theme, theme);
    assert.equal(s.locked, day);
    assert.equal(SK.used(s, day), 1);
  }
  assert.equal(SK.settings({ theme: "unknown" }).theme, "system");
});

test("only /shorts/<id> is a video route", () => {
  assert.equal(SK.shortId("/shorts/a_-12/"), "a_-12");
  for (const p of ["/", "/shorts", "/watch", "/channel/shorts/x", "/shorts/a/more"])
    assert.equal(SK.shortId(p), null);
});
test("asking does not spend the allowance or count as a block", () => {
  const s = fresh();
  assert.equal(SK.decide(s, day, "enter"), "ask");
  SK.decide(s, day, "recheck");
  assert.deepEqual(s.days[day].soft, { attempts: 1, grants: 0, blocks: 0, exits: 0, ms: 0 });
  assert.equal(SK.decide(s, day, "allow"), "play");
  assert.equal(s.days[day].soft.attempts, 1);
  assert.equal(SK.used(s, day), 0);
});
test("strict limit locks on final view, then resets by local date", () => {
  const s = fresh();
  SK.configure(s, { strictLimit: true, dailyLimit: 1 }, day);
  SK.decide(s, day, "enter");
  SK.decide(s, day, "allow");
  SK.record(s, "soft", noon(day) - 3000, noon(day), "strict", noon(day));
  for (const patch of [{ dailyLimit: 0 }, { dailyLimit: 2 }, { strictLimit: false }, { mode: "observe" }])
    assert.throws(() => SK.configure(s, patch, day, noon(day)));
  assert.equal(SK.decide(s, day, "enter"), "block");
  const tomorrow = SK.offset(day, 1);
  assert.equal(SK.decide(s, tomorrow, "enter"), "ask");
  assert.equal(SK.used(s, tomorrow), 0);
  SK.configure(s, { mode: "observe" }, tomorrow);
  assert.equal(s.locked, null);
});
test("passive playback never uses a soft grant, hard mode never grants", () => {
  const s = fresh();
  SK.configure(s, { mode: "observe", dailyLimit: 1 }, day);
  for (let i=0; i<10; i++) assert.equal(SK.decide(s, day, "enter"), "play");
  SK.configure(s, { mode: "hard" }, day);
  assert.equal(SK.decide(s, day, "enter"), "block");
  assert.equal(SK.used(s, day), 0);
  assert.equal(s.days[day].hard.blocks, 1);
});
test("0 means unlimited in soft mode", () => {
  const s = fresh();
  SK.configure(s, { dailyLimit: 0, strictLimit: true }, day);
  for (let i=0; i<55; i++) {
    assert.equal(SK.decide(s, day, "enter"), "ask");
    assert.equal(SK.decide(s, day, "allow"), "play");
  }
  assert.equal(s.locked, null);
});
test("split at local midnight including New Year", () => {
  const s = fresh();
  const t = +new Date(2027, 0, 1);
  SK.record(s, "observe", t-1700, t+500);
  assert.equal(s.days["2026-12-31"].observe.ms, 1700);
  assert.equal(s.days["2027-01-01"].observe.ms, 500);
});
test("ignore invalid and suspended intervals", () => {
  const s = fresh();
  for (const pair of [[0, 20000], [100, 50], [0, NaN]]) SK.record(s, "soft", ...pair);
  SK.record(s, "invalid", 0, 5);
  assert.deepEqual(s.days, {});
});
test("legacy estimates, content IDs and secrets stay out of the CSV", () => {
  const s = SK.migrate({ settings: { botToken: "secret", dailyLimit: 1 },
    "shortsKillerEvent:a": { type: "saved_estimate", date: day, minutes: 1 },
    "shortsKillerEvent:b": { type: "watched", date: day, shortId: "private" }
  }, day);
  assert.equal(SK.used(s, day), 1);
  assert.equal(SK.decide(s, day, "enter"), "block");
  assert.equal(SK.total(s.days[day], "ms"), 0);
  assert.doesNotMatch(JSON.stringify(s), /private|secret|saved_estimate/);
  assert.equal(SKAnalytics.csv(SKAnalytics.report(s)).split("\r\n")[1].split(",").slice(0, 8).join(","),
    day + ",0,1,0,1,0,0,1");
});
test("history is unlimited by default and can retain 60 local calendar dates", () => {
  const s = fresh();
  for (let n=0; n<75; n++) SK.bucket(s, SK.offset(day, -n), "soft");
  SK.maintain(s, day);
  assert.equal(s.retentionDays, null);
  assert.equal(Object.keys(s.days).length, 75);
  s.retentionDays = 60;
  SK.maintain(s, day);
  assert.equal(Object.keys(s.days).length, 60);
  assert.ok(s.days[SK.offset(day,-59)]);
});
function startWorker(store, today = SK.dateKey(), now = noon(today), notices = [], events = SKEvents, beforeSet = () => {}) {
  let listener;
  const chrome = {
    storage: { local: {
      setAccessLevel: async () => {},
      getBytesInUse: async () => Buffer.byteLength(JSON.stringify(store)),
      get: async k => structuredClone(k ? Object.fromEntries((Array.isArray(k) ? k : [k]).map(key => [key, store[key]])) : store),
      remove: async keys => { for (const key of keys) delete store[key]; },
      set: async obj => {
        await new Promise(resolve => setImmediate(resolve));
        beforeSet(obj);
        Object.assign(store, structuredClone(obj));
      }
    } },
    tabs: { query: async () => [{ id: 1 }, { id: 2 }],
      sendMessage: async (tab, message) => { notices.push({ tab, type: message.type }); } },
    runtime: { getURL: p => "chrome-extension://test/" + p,
      onMessage: { addListener: fn => { listener = fn; } } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../worker.js"), "utf8"),
    { SK, SKProfiles, SKLimits, SKAnalytics, SKBackup, SKEvents: events, crypto,
      Date: class extends Date { static now() { return now; } }, chrome,
      importScripts: () => {} });
  return (type, tab, data = {}) => new Promise(resolve => listener({
    type, mode: "soft", profileId: store.journal?.activeProfileId, ...data },
    tab ? { tab: { id: tab }, url: "https://www.youtube.com/shorts/" + tab } :
      { url: chrome.runtime.getURL("popup.html") }, resolve));
}
test("manual Telegram runs through saved settings and shares local period totals", async () => {
  const store = { journal: fresh() };
  const sent = [];
  SK.bucket(store.journal, day, "soft").ms = 123456;
  const call = startWorker(store, day, noon(day), [], { ...SKEvents,
    sendTelegram: async (account, text) => { sent.push({ chatId: account.chatId, text }); } });
  assert.equal((await call("sendReport", null, { period: "day" })).ok, false);
  const account = { enabled: true, botToken: "123:test_token", chatId: "456" };
  assert.ok((await call("save", null, { telegram: account })).ok);
  assert.equal((await call("sendReport", 1, { period: "day" })).ok, false);
  for (const period of ["day", "week", "month"]) {
    assert.ok((await call("sendReport", null, { period })).ok);
    assert.equal(sent.at(-1).text, SKEvents.reportText(store.journal, SKEvents.period(period, noon(day))));
    assert.match(sent.at(-1).text, /2 мин 03 с/);
  }
  assert.equal(sent.length, 3);
  assert.ok((await call("save", null, { telegram: { enabled: false } })).ok);
  assert.equal(store.telegram.botToken, "");
  assert.equal(store.telegram.chatId, "");
  assert.equal((await call("sendReport", null, { period: "week" })).ok, false);
});

test("backups replace history and profiles, keep local credentials disabled, and reject stale playback", async () => {
  const source = { settings: { botToken: "111:source_secret", chatId: "111" } };
  const original = startWorker(source, day);
  for (const [name, activate] of [["Учёба", true], ["Отдых", false]]) {
    assert.ok((await original("saveProfile", null, { name, activate, settings: SKProfiles.base })).ok);
  }
  SK.bucket(source.journal, day, "soft").views = 2;
  SK.bucket(source.journal, SK.offset(day, -1), "observe").ms = 1234;
  source.journal.legacy[day] = { attempts: 2, grants: 2 };
  await original("time", 1, { start: noon(day) - 1200, end: noon(day), opening: "new" });
  assert.ok((await original("save", null, { notificationSettings: { weekly: "site" } })).ok);
  source.journal.analyticsOpenings = { 1: { key: "runtime-secret" } };
  const { text } = await original("createBackup");
  assert.doesNotMatch(text, /source_secret|runtime-secret|botToken|chatId|analyticsOpenings/);
  const target = { settings: { botToken: "222:local_secret", chatId: "222" } };
  let call = startWorker(target, day);
  await call("selectProfile", null, { id: "observe" });
  SK.bucket(target.journal, SK.offset(day, -10), "observe").ms = 900;
  const before = structuredClone(target);
  assert.equal((await call("inspectBackup", null, { text })).profiles, 3); // Включая профиль миграции.
  assert.equal((await call("restoreBackup", null, { text })).ok, false);
  const broken = text.replace("1234", "4321");
  assert.match((await call("restoreBackup", null, { text: broken, confirmed: true })).error, /Контрольная сумма/);
  assert.match((await call("restoreBackup", null, { text: text.replace('"version":1', '"version":99'), confirmed: true })).error,
    /версия копии не поддерживается/);
  assert.deepEqual(target, before);
  call = startWorker(target, day, noon(day), [], SKEvents, update => {
    if (update.journal?.dataRevision) throw Error("quota");
  });
  assert.match((await call("restoreBackup", null, { text, confirmed: true })).error, /записать/);
  assert.deepEqual(target, before);
  call = startWorker(target, day);
  for (let i = 0; i < 2; i++) {
    assert.ok((await call("restoreBackup", null, { text, confirmed: true })).ok);
    assert.deepEqual(target.journal.days, source.journal.days);
    assert.deepEqual(target.journal.analyticsDays, source.journal.analyticsDays);
    assert.equal(target.notificationSettings.weekly, "site");
    assert.equal(SK.priorGrants(target.journal, day), 2);
    assert.equal(SK.used(target.journal, day), 4);
    assert.equal((await call("time", 1, { start: noon(day) - 3000, end: noon(day) })).action, "retry");
  }
  assert.deepEqual(target.telegram, { botToken: "222:local_secret", chatId: "222", enabled: false, weekly: false });
  const history = structuredClone(target.journal.days);
  assert.ok((await call("resetSettings", null, { confirmed: true })).ok);
  assert.deepEqual(target.journal.days, history);
  assert.equal(target.journal.profiles.length, 0);
  assert.equal(target.journal.activeProfileId, null);
  assert.equal(target.telegram.botToken, "");
});
test("real worker queue admits just one concurrent request for the final slot", async () => {
  const store = { settings: { dailyLimit: 1, strictLimit: true, botToken: "secret" } };
  const end = noon(day);
  const notices = [];
  const call = startWorker(store, day, end, notices);
  const entries = await Promise.all([call("enter", 1), call("enter", 2)]);
  assert.deepEqual(entries.map(r => r.action), ["ask", "ask"]);
  const allowances = await Promise.all([call("allow", 1), call("allow", 2)]);
  assert.deepEqual(allowances.map(r => r.action), ["play", "play"]);
  const sample = { start: end - 3000, end, viewedAt: end };
  const results = await Promise.all([call("time", 1, { ...sample, opening: "first" }),
    call("time", 2, { ...sample, opening: "second" })]);
  assert.deepEqual(results.map(r => r.action), ["counted", "block"]);
  assert.equal(results[0].finish, true);
  assert.ok(notices.some(notice => notice.tab === 2 && notice.type === "accessChanged"));
  assert.equal((await call("continue", 1, { opening: "first" })).action, "play");
  assert.equal((await call("continue", 2, { opening: "second" })).reason, "dailyCount");
  assert.equal(SK.total(store.journal.days[day], "blocks"), 1);
  await call("boundary", 1, { opening: "first" });
  assert.equal((await call("continue", 1, { opening: "first" })).reason, "dailyCount");
  assert.equal(store.journal.locked, day);
  assert.equal(SK.used(store.journal, day), 1);
  assert.equal((await call("read", 1)).ok, false);
  assert.equal((await call("save", 2)).ok, false);
  assert.doesNotMatch(JSON.stringify(entries), /secret/);
});

test("the worker keeps only accepted choice counts and separates exits from denials", async () => {
  const store = {};
  const call = startWorker(store, day);
  await call("saveProfile", null, { name: "Причины", activate: true,
    settings: { ...SKProfiles.base, question: "choice" } });
  for (const [i, choice] of ["bored", "bored", "habit", "private text"].entries()) {
    const data = { opening: "view-" + i };
    await call("enter", 1, data);
    await call("allow", 1, { ...data, choice });
    await call("allow", 1, { ...data, choice });
  }
  await call("enter", 1, { opening: "skipped" });
  await call("exit", 1, { viewKey: "skipped" });
  const row = SKAnalytics.day(store.journal, day);
  assert.deepEqual(row.reasons, { bored: 2, habit: 1 });
  assert.equal(row.exits, 1);
  assert.equal(row.blocks, 0);
  assert.doesNotMatch(JSON.stringify(store), /private text/);
});

test("unversioned 0.9 journal keeps its counters and lock, without duplicate events or private fields", async () => {
  const journal = fresh();
  delete journal.schemaVersion;
  delete journal.retentionDays;
  journal.locked = day;
  journal.legacy[day] = { attempts: 2, grants: 1, shortId: "private" };
  Object.assign(SK.bucket(journal, day, "soft"), { grants: 2, ms: 4600, url: "private" });
  const store = { journal, telegram: { botToken: "secret", chatId: "private" },
    "shortsKillerEvent:a": { type: "watched", date: day } };
  for (let i = 0; i < 2; i++) {
    const { state } = await startWorker(store, day)("read");
    assert.equal(state.schemaVersion, 1);
    assert.equal(state.locked, day);
    assert.equal(SK.used(state, day), 3);
    assert.equal(state.days[day].soft.ms, 4600);
    assert.doesNotMatch(JSON.stringify(store.journal), /private|secret/);
    assert.equal(store.telegram.botToken, "secret");
  }
});

test("restart preserves settings, history and retention, idle expiry persists even on init", async () => {
  const store = { settings: { timerSeconds: 30 }, "shortsKillerEvent:old": { type: "trigger", date: day } };
  const call = startWorker(store, day, noon(day));
  assert.ok((await call("save", null, { patch: { theme: "dark", answer: "private" } })).ok);
  await call("enter", 1, { shortId: "private", title: "private", channel: "private" });
  await call("allow", 1);
  await call("time", 1, { start: noon(day) - 3000, end: noon(day), viewedAt: noon(day) });
  const later = startWorker(store, SK.offset(day, 90));
  const { state } = await later("read");
  assert.equal(state.config.timerSeconds, 30);
  assert.equal(state.config.theme, "dark");
  assert.equal(SK.used(state, day), 1);
  assert.doesNotMatch(JSON.stringify(store.journal), /private/);
  assert.ok((await later("setRetention", null, { days: 91 })).ok);
  assert.ok(store.journal.days[day]);
  const next = startWorker(store, SK.offset(day, 91));
  assert.ok((await next("init", 1)).ok);
  assert.equal(store.journal.retentionDays, 91);
  assert.deepEqual(store.journal.days, {});
  assert.deepEqual(store.journal.legacy, {});
  assert.equal(store["shortsKillerEvent:old"], undefined);
  assert.ok((await next("setRetention", null, { days: null })).ok);
  assert.equal(store.journal.retentionDays, null);
});

test("inclusive range and explicit full deletion affect only statistical data", async () => {
  const store = { journal: fresh(), telegram: { botToken: "secret" }, other: 42 };
  const dates = [-3, -2, -1, 0].map(n => SK.offset(day, n));
  for (const date of dates) {
    SK.bucket(store.journal, date, "observe").ms = 1234;
    store.journal.legacy[date] = { grants: 1, attempts: 2 };
    store["shortsKillerEvent:" + date] = { date, type: "watched" };
  }
  const call = startWorker(store, day);
  const range = { from: dates[1], to: dates[2] };
  const [clear, enter] = await Promise.all([call("clearHistory", null, { range }), call("enter", 1)]);
  assert.ok(clear.ok && enter.ok);
  for (const rows of [store.journal.days, store.journal.legacy]) {
    assert.deepEqual(Object.keys(rows), [dates[0], day]);
  }
  assert.equal(store.journal.days[day].soft.attempts, 1);
  assert.ok(store["shortsKillerEvent:" + dates[0]]);
  assert.equal(store["shortsKillerEvent:" + dates[1]], undefined);
  assert.ok((await call("clearHistory", null, { range: { all: true } })).ok);
  assert.deepEqual(store.journal.days, {});
  assert.deepEqual(store.journal.legacy, {});
  assert.deepEqual(store.journal.config, fresh().config);
  assert.equal(store.other, 42);
  assert.equal(store.telegram.botToken, "secret");
  assert.ok(!Object.keys(store).some(k => k.startsWith("shortsKillerEvent:")));
});

test("invalid or untrusted history requests and strict protection cannot remove data", async () => {
  const store = { journal: fresh() };
  SKProfiles.init(store.journal, true);
  SK.upgradePlayback(store.journal);
  SK.bucket(store.journal, SK.offset(day, -1), "soft").ms = 100;
  const call = startWorker(store, day);
  const before = structuredClone(store);
  for (const days of [undefined, 0, -1, 1.5, "1", Number.MAX_SAFE_INTEGER]) {
    assert.equal((await call("setRetention", null, { days })).ok, false);
  }
  for (const range of [undefined, {}, { from: day }, { from: day, to: "2027-02-29" },
    { from: day, to: SK.offset(day, -1) }, { all: true, from: day }]) {
    assert.equal((await call("clearHistory", null, { range })).ok, false);
  }
  const payload = { days: 1, range: { all: true } };
  for (const type of ["setRetention", "clearHistory"]) {
    assert.equal((await call(type, 1, payload)).ok, false);
  }
  assert.deepEqual(store, before);
  store.journal.locked = day;
  for (const type of ["setRetention", "clearHistory"]) {
    assert.equal((await call(type, null, payload)).ok, false);
  }
  assert.ok(store.journal.days[SK.offset(day, -1)]);
});

test("unsupported future journal versions are never overwritten", async () => {
  const store = { journal: { schemaVersion: 999, future: "untouched" } };
  const before = structuredClone(store);
  assert.equal((await startWorker(store, day)("enter", 1)).ok, false);
  assert.deepEqual(store, before);
});

test("late playback across midnight cannot recreate expired dates", async () => {
  const store = { journal: fresh() };
  const midnight = +new Date(day + "T00:00:00");
  const call = startWorker(store, day, midnight + 1000);
  assert.ok((await call("setRetention", null, { days: 1 })).ok);
  assert.ok((await call("time", 1, { start: midnight - 2000, end: midnight + 1000 })).ok);
  assert.deepEqual(Object.keys(store.journal.days), [day]);
  assert.equal(store.journal.days[day].soft.ms, 1000);
});

test("the five presets retain the recommended defaults when a copy is edited", async () => {
  const expected = [
    ["observe", 0, 0, 0, "off", 0, 0, false, false],
    ["soft", 5, 60, 0, "reflect", 0, 0, false, false],
    ["soft", 10, 30, 30, "choice", 15, 5, true, false],
    ["soft", 15, 15, 15, "text", 5, 5, true, true],
    ["hard", 0, 0, 0, "off", 0, 0, true, false]
  ];
  assert.deepEqual(SKProfiles.presets.map(({ settings: s }) =>
    [s.mode, s.timerSeconds, s.dailyMinutes, s.dailyLimit, s.question,
      s.breakAfterMinutes, s.breakMinutes, s.hideShortsEverywhere, s.strictLimit]), expected);
  const store = {};
  const call = startWorker(store, day);
  const preset = SKProfiles.presets[2];
  assert.ok((await call("saveProfile", null, {
    name: "Копия", activate: true, settings: { ...preset.settings, dailyLimit: 27 }
  })).ok);
  assert.equal(store.journal.config.dailyLimit, 27);
  assert.ok((await call("selectProfile", null, { id: preset.id })).ok);
  assert.equal(store.journal.config.dailyLimit, 30);
  assert.equal(store.journal.profiles[0].settings.dailyLimit, 27);
});

test("profile values above recommended maxima require confirmation", async () => {
  const store = {};
  const call = startWorker(store, day);
  for (const [key, , max] of SKProfiles.numbers) {
    const request = value => ({ name: key, settings: { ...SKProfiles.base, [key]: value } });
    for (const value of [0, 1, max]) assert.ok((await call("saveProfile", null, request(value))).ok);
    for (const value of [-1, 1.5, max + 1]) {
      assert.equal((await call("saveProfile", null, request(value))).ok, false);
    }
    assert.ok((await call("saveProfile", null, { ...request(max + 1), confirmed: true })).ok);
    assert.equal(store.journal.profiles.at(-1).settings[key], max + 1);
  }
});

test("migrated protection persists and today's old allowances expire at midnight", async () => {
  const journal = fresh();
  journal.locked = day;
  journal.config.strictLimit = true;
  SK.bucket(journal, day, "soft").grants = 2;
  const store = { journal };
  const call = startWorker(store, day);
  assert.equal((await call("read")).state.activeProfileId, "legacy-0.9");
  assert.equal((await call("selectProfile", null, { id: "observe" })).ok, false);
  assert.equal((await call("deleteProfile", null, { id: "legacy-0.9" })).ok, false);
  assert.equal((await call("selectProfile", 1, { id: "observe" })).ok, false);
  const tomorrow = SK.offset(day, 1);
  const { state } = await startWorker(store, tomorrow)("read");
  assert.equal(state.locked, null);
  assert.equal(SK.used(state, tomorrow), 0);
  assert.equal(SK.used(state, day), 2);
});

test("strict and fixed protection enforce the same permissions, including stale UI requests", async () => {
  for (const protection of ["normal", "strict-count", "strict-time", "fixed"]) {
    const store = {};
    const now = noon(day);
    let call = startWorker(store, day, now);
    const fixed = protection === "fixed";
    const strict = protection.startsWith("strict");
    const settings = { ...SKProfiles.base, dailyLimit: 1, dailyMinutes: 1,
      strictLimit: strict, lockHours: fixed ? 30 : 0 };
    const { state: initial } = await call("saveProfile", null, { name: "Профиль", settings, activate: true });
    const id = initial.activeProfileId;
    const switchTo = profile => call("selectProfile", null, { id: profile });
    const edit = changes => call("saveProfile", null, { id, name: "Изменённый",
      settings: { ...settings, ...changes } });
    if (!fixed) assert.ok((await edit({})).ok, "editable before exhaustion");
    if (protection === "strict-time") SK.bucket(store.journal, day, "soft").ms = 59000;
    const from = now - (protection === "strict-time" ? 1000 : 3000);
    if (!fixed) await call("time", 1, {
      start: from, end: now, ...(protection === "strict-time" ? {} : { viewedAt: now }), opening: "last"
    });

    call = startWorker(store, day, now + 1000); // Новый фоновый процесс.
    const { state } = await call("read");
    if (protection === "normal") {
      assert.ok((await edit({ dailyLimit: 2 })).ok);
      assert.ok((await switchTo("observe")).ok);
      assert.equal(SK.used(store.journal, day), 1);
      continue;
    }

    const lock = SK.protection(state, now + 1000);
    assert.equal(lock.reason, fixed ? "fixed" : "strict");
    assert.equal(lock.until, fixed ? now + 30 * 3600000 : SK.midnightAfter(now));
    const before = structuredClone(store);
    for (const attempt of [
      () => switchTo("observe"), () => switchTo("strict"), () => switchTo("block"),
      () => edit({ dailyLimit: 0 }), () => edit({ strictLimit: false, lockHours: 0 }),
      () => call("deleteProfile", null, { id }),
      () => call("saveProfile", null, { name: "Другой", settings, activate: true }),
      () => call("setRetention", null, { days: 1 }),
      () => call("clearHistory", null, { range: { all: true } }),
      () => call("clearHistory", null, { range: { from: SK.offset(day, -1), to: day } }),
      () => call("restoreBackup"), () => call("resetSettings")
    ]) {
      const reply = await attempt();
      assert.equal(reply.ok, false);
      assert.equal(reply.error, SK.protectionText(lock));
    }
    assert.deepEqual(store, before);
    const { state: created } = await call("saveProfile", null, { name: "Другой", settings: SKProfiles.base });
    const other = created.profiles.at(-1).id;
    assert.ok((await call("saveProfile", null, { id: other, name: "Копия", settings: SKProfiles.base })).ok);
    assert.ok((await call("save", null, { patch: { theme: "dark" }, telegram: { chatId: "test" } })).ok);
    assert.ok((await call("save", null, { notificationSettings: { restored: "site" } })).ok);
    assert.equal((await call("read")).notificationSettings.restored, "site");
    assert.equal((await call("read")).state.config.theme, "dark");
    assert.match(SKAnalytics.csv(SKAnalytics.report((await call("read")).state)), /^date,playback_ms,/);

    const tomorrow = SK.offset(day, 1);
    call = startWorker(store, tomorrow, SK.midnightAfter(now));
    assert.equal(SK.used((await call("read")).state, tomorrow), 0);
    if (fixed) {
      assert.equal((await call("read")).state.fixedUntil, lock.until);
      assert.equal((await switchTo("observe")).ok, false);
      call = startWorker(store, SK.dateKey(new Date(lock.until)), lock.until);
      assert.equal((await call("read")).state.fixedUntil, undefined);
      assert.ok((await call("read")).ok, "reading does not restart the fixed period");
    }
    assert.ok((await switchTo("observe")).ok);
  }
});

test("2999 ms, pause, threshold and repeated playback count once per opening", () => {
  const firstOpening = { ms: 0 };
  assert.equal(SK.progress(firstOpening, 0, 2000), undefined);
  assert.equal(SK.progress(firstOpening, 7000, 7999), undefined);
  assert.equal(SK.progress(firstOpening, 7999, 8250), 8000);
  assert.equal(SK.progress(firstOpening, 8250, 14000), undefined);
  // После A → B → A начинается отдельное открытие того же ролика.
  const nextOpening = { ms: 0 };
  assert.equal(SK.progress(nextOpening, 15000, 18000), 18000);
});

test("common usage spans profiles, and a view at midnight belongs to the new day", () => {
  const s = fresh();
  SK.upgradePlayback(s);
  const end = noon(day);
  for (let i = 0; i < 10; i++) {
    for (let j = 0; j < 6; j++) {
      const start = end + (i * 6 + j) * 10000;
      SK.record(s, "observe", start, start + 10000, i < 4 ? "moderate" : "light",
        j === 0 ? start + 3000 : undefined);
    }
  }
  assert.deepEqual(SK.remaining(s, day, 15, 15), { ms: 300000, views: 5 });
  assert.deepEqual(SK.remaining(s, day, 30, 30), { ms: 1200000, views: 20 });
  const rows = s.profileDays[day];
  assert.deepEqual(rows["profile:moderate"], { ms: 240000, views: 4 });
  assert.deepEqual(rows["profile:light"], { ms: 360000, views: 6 });
  assert.equal(SK.total(rows, "ms"), SK.total(s.days[day], "ms"));
  assert.equal(SK.total(rows, "views"), SK.used(s, day));
  const next = SK.offset(day, 1);
  const midnight = +new Date(next + "T00:00:00");
  SK.record(s, "observe", midnight - 2000, midnight + 3000, "light", midnight);
  assert.equal(rows["profile:light"].ms, 362000);
  assert.deepEqual(s.profileDays[next]["profile:light"], { ms: 3000, views: 1 });
  assert.equal(SK.used(s, day), 10);
  assert.equal(SK.used(s, next), 1);
  SK.removeHistory(s, SK.historyFilter({ from: day, to: day }));
  assert.deepEqual(Object.keys(s.profileDays), [next]);
});
