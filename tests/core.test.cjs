const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const SK = require("../core.js");
const day = "2026-12-18";
const fresh = () => SK.migrate({}, day);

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
  assert.equal(SK.used(s, day), 1);
});
test("strict limit locks on final grant, then resets by local date", () => {
  const s = fresh();
  SK.configure(s, { strictLimit: true, dailyLimit: 1 }, day);
  SK.decide(s, day, "enter");
  SK.decide(s, day, "allow");
  for (const patch of [{ dailyLimit: 0 }, { dailyLimit: 2 }, { strictLimit: false }, { mode: "observe" }])
    assert.throws(() => SK.configure(s, patch, day));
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
  assert.equal(SK.csv(s).split("\r\n")[1], day + ",soft,0,1,0,1,0");
});
test("retain only 60 calendar dates", () => {
  const s = fresh();
  for (let n=0; n<75; n++) SK.bucket(s, SK.offset(day, -n), "soft");
  SK.maintain(s, day);
  assert.equal(Object.keys(s.days).length, 60);
  assert.ok(s.days[SK.offset(day,-59)]);
});
test("real worker queue admits just one concurrent request for the final slot", async () => {
  const store = { settings: { dailyLimit: 1, strictLimit: true, botToken: "secret" } };
  let listener;
  const chrome = {
    storage: { local: {
      setAccessLevel: async () => {},
      get: async k => structuredClone(k ? { [k]: store[k] } : store),
      set: async obj => { await new Promise(resolve => setImmediate(resolve)); Object.assign(store, structuredClone(obj)); }
    } },
    runtime: { getURL: p => "chrome-extension://test/" + p,
      onMessage: { addListener: fn => { listener = fn; } } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../worker.js"), "utf8"),
    { SK, chrome, importScripts: () => {} });
  const call = (type, tab) => new Promise(resolve => listener({ type, mode: "soft" },
    { url: "https://www.youtube.com/shorts/" + tab }, resolve));
  const entries = await Promise.all([call("enter", 1), call("enter", 2)]);
  assert.deepEqual(entries.map(r => r.action), ["ask", "ask"]);
  const results = await Promise.all([call("allow", 1), call("allow", 2)]);
  assert.deepEqual(results.map(r => r.action), ["play", "block"]);
  assert.equal(store.journal.locked, SK.dateKey());
  assert.equal((await call("read", 1)).ok, false);
  assert.equal((await call("save", 2)).ok, false);
  assert.doesNotMatch(JSON.stringify(entries), /secret/);
});
