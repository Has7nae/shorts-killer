const test = require("node:test");
const assert = require("node:assert/strict");
const SK = require("../core.js");
const limits = require("../limits.js");
const analytics = require("../analytics.js");

const start = +new Date(2026, 11, 18, 12);
const day = SK.dateKey(new Date(start));
const minute = 60000;

function journal(config) {
  const state = SK.migrate({}, day);
  SK.upgradePlayback(state);
  state.config = SK.settings({ timerSeconds: 0, question: "off", dailyLimit: 0, ...config });
  state.activeProfileId = "test";
  return state;
}
function playback(state, from, to, { opening = "first", viewedAt } = {}) {
  return limits.playback(state, { mode: "soft", profileId: "test", start: from, end: to, opening, viewedAt }, to);
}
function tickMinutes(state, minutes, at = start) {
  for (let second = 0; second < minutes * 60; second += 10) {
    playback(state, at + second * 1000, at + (second + 10) * 1000);
  }
  return at + minutes * minute;
}

test("profile changes share the daily budget and retain the analytics breakdown after restart", () => {
  const state = journal({ dailyMinutes: 15 });
  const next = tickMinutes(state, 10);
  assert.equal(SK.remaining(state, day).ms, 5 * minute);
  state.activeProfileId = "rest";
  state.config.dailyMinutes = 30;
  for (let at = next; at < next + 5 * minute; at += 10000) {
    limits.playback(state, { mode: "soft", profileId: "rest", start: at, end: at + 10000 }, at + 10000);
  }
  const restarted = JSON.parse(JSON.stringify(state));
  assert.equal(SK.remaining(restarted, day).ms, 15 * minute);
  const report = analytics.report(restarted, { from: day, to: day });
  assert.equal(report.totals.ms, 15 * minute);
  assert.equal(report.profiles["profile:test"].ms, 10 * minute);
  assert.equal(report.profiles["profile:rest"].ms, 5 * minute);
  assert.ok(analytics.csv(report).startsWith("date,playback_ms,"));
  assert.equal(analytics.csv(report).split("\r\n")[1].split(",")[1], String(15 * minute));
});

test("the shared decision composes independent timers and questions", () => {
  for (const timerSeconds of [0, 2]) {
    for (const question of ["off", "reflect", "choice", "text"]) {
      const state = journal({ question, timerSeconds });
      const result = limits.decision(state, { type: "enter" }, start);
      if (timerSeconds || question !== "off") {
        assert.equal(result.action, "ask");
        assert.deepEqual(result.prompt, { question, timerSeconds });
      } else {
        assert.equal(result.action, "play");
        assert.equal(result.prompt, undefined);
      }
      assert.equal(limits.decision(state, { type: "allow" }, start).action, "play");
    }
  }
});

test("a break ending inside a blocked window cannot grant access, and observation ignores both", () => {
  const state = journal({ timerSeconds: 5, question: "text", dailyLimit: 2, dailyMinutes: 1,
    breakMinutes: 5, scheduleEnabled: true,
    schedule: [{ days: [new Date(start).getDay()], start: 724, end: 728 }] });
  const restEnd = start + 4 * minute;
  state.session = { ms: 59000, views: 1, lastAt: start - minute, until: restEnd, finish: null };
  SK.bucket(state, day, "soft").views = 1;
  assert.equal(limits.status(state, restEnd - 1, "first-tab").reason, "break");
  for (const opening of ["first-tab", "second-tab"]) {
    for (const type of ["enter", "recheck", "allow", "continue"]) {
      const blocked = limits.decision(state, { type, opening, wasBlocked: type !== "enter" }, restEnd);
      assert.equal(blocked.action, "block");
      assert.equal(blocked.reason, "schedule");
      assert.equal(blocked.until, start + 8 * minute);
      assert.equal(blocked.prompt, undefined);
    }
  }
  assert.equal(SK.total(state.days[day], "blocks"), 2);
  assert.equal(limits.decision(state, { type: "recheck", opening: "second-tab" }, start + 8 * minute).action, "ask");
  assert.equal(SK.used(state, day), 1);
  SK.bucket(state, day, "soft").ms = minute;
  state.config.mode = "observe";
  assert.equal(limits.decision(state, { type: "enter" }, start + minute).action, "play");
  const observed = limits.playback(state, { mode: "observe", profileId: "test",
    opening: "first-tab", start, end: start + 3000, viewedAt: start + 3000 }, start + 3000);
  assert.equal(observed.action, "counted");
  assert.equal(observed.finish, false);
  assert.equal(SK.used(state, day), 2);
});

test("tenth view may finish once, including across requests and tabs", () => {
  const state = journal({ dailyLimit: 10 });
  SK.bucket(state, day, "observe").views = 9;
  assert.equal(playback(state, start, start + 3000, { viewedAt: start + 3000 }).finish, true);
  assert.equal(SK.used(state, day), 10);
  assert.equal(limits.status(state, start + 3000, "first"), null);
  assert.equal(limits.status(state, start + 3000, "other-tab").reason, "dailyCount");
  limits.boundary(state, start + 4000, "first");
  assert.equal(limits.status(state, start + 4000, "second-cycle").reason, "dailyCount");
});

test("daily time cuts off the final allowed view, takes priority and stops charging", () => {
  const state = journal({ dailyLimit: 1, dailyMinutes: 1, strictLimit: true,
    breakMinutes: 5, breakAfterMinutes: 1 });
  SK.bucket(state, day, "soft").ms = 56500;
  state.session = { ms: 56500, views: 0, lastAt: start, until: 0, finish: null };
  assert.equal(playback(state, start, start + 3000, { viewedAt: start + 3000 }).finish, true);
  const stop = playback(state, start + 3000, start + 4000);
  assert.equal(stop.reason, "dailyTime");
  assert.equal(SK.total(state.days[day], "ms"), minute);
  assert.equal(playback(state, start + 5000, start + 6000, { opening: "other" }).reason, "dailyTime");
  assert.equal(SK.total(state.days[day], "ms"), minute);
  SK.maintain(state, day);
  assert.equal(state.locked, day);
});

test("a daily interval crosses local midnight without using yesterday's remainder", () => {
  const state = journal({ dailyMinutes: 1 });
  const midnight = new Date(start);
  midnight.setHours(24, 0, 0, 0);
  const boundary = +midnight;
  SK.bucket(state, day, "soft").ms = 57000;
  playback(state, boundary - 2000, boundary + 2500, { viewedAt: boundary });
  assert.equal(SK.total(state.days[day], "ms"), 59000);
  assert.equal(SK.used(state, day), 0);
  assert.equal(SK.used(state, SK.dateKey(midnight)), 1);
  assert.equal(SK.total(state.days[SK.dateKey(midnight)], "ms"), 2500);
});

test("13 minutes plus a 3-minute rest leaves 2 minutes, 5 minutes starts a new session", () => {
  for (const rest of [3, 5]) {
    const state = journal({ breakAfterMinutes: 15, breakMinutes: 5 });
    const pauseAt = tickMinutes(state, 13);
    const resumed = JSON.parse(JSON.stringify(state)); // Перезапуск фонового процесса.
    const next = pauseAt + rest * minute;
    tickMinutes(resumed, 2, next);
    const result = limits.status(resumed, next + 2 * minute, "other-tab");
    assert.equal(result?.reason, rest === 3 ? "break" : undefined);
    assert.equal(resumed.session.ms, (rest === 3 ? 15 : 2) * minute);
    assert.equal(SK.total(resumed.days[day], "ms"), 15 * minute);
    if (result) {
      assert.equal(limits.status(resumed, result.until, "other-tab"), null);
      assert.equal(resumed.session.ms, 0);
    }
  }
});

test("a count-based break starts after finishing; a time-based break interrupts the same view", () => {
  for (const timed of [false, true]) {
    const state = journal({ breakAfterCount: 1, breakMinutes: 5, breakAfterMinutes: timed ? 1 : 0 });
    if (timed) state.session = { ms: 56500, views: 0, lastAt: start, until: 0, finish: null };
    assert.equal(playback(state, start, start + 3000, { viewedAt: start + 3000 }).finish, true);
    assert.equal(limits.status(state, start + 3000, "first"), null);
    assert.equal(limits.status(state, start + 3000, "other-tab").reason, "break");
    if (timed) assert.equal(playback(state, start + 3000, start + 4000).reason, "break");
    else limits.boundary(state, start + 4000, "first");
    const persisted = JSON.parse(JSON.stringify(state));
    const { reason, until } = limits.status(persisted, start + 4000, "next-cycle");
    assert.equal(reason, "break");
    assert.equal(until, start + 4000 + 5 * minute);
    assert.equal(limits.status(persisted, until, "next-cycle"), null);
    assert.equal(SK.used(persisted, day), 1);
  }
});
