const assert = require("node:assert/strict");
const test = require("node:test");
const SK = require("../core.js");
const analytics = require("../analytics.js");
const limits = require("../limits.js");

const date = "2026-12-18";
const noon = +new Date(date + "T12:00:00");
const minute = 60000;
const fresh = (patch = {}) => {
  const state = SK.migrate({}, date);
  SK.upgradePlayback(state);
  state.config = SK.settings({ dailyLimit: 0, question: "off", timerSeconds: 0, ...patch });
  state.activeProfileId = "study";
  return state;
};
function play(state, start, ms, id, threshold, tab = 1) {
  const tracking = analytics.trackOpening(state, tab, id);
  return limits.playback(state, {
    start, end: start + ms, mode: state.config.mode, profileId: state.activeProfileId,
    opening: id, viewedAt: threshold === undefined ? undefined : start + threshold
  }, start + ms, tracking);
}

test("short openings, counted openings and their loops contribute to the right totals", () => {
  let state = fresh();
  for (const [i, ms] of [2000, 4000, 8000].entries()) {
    const time = noon + i * 10000;
    limits.decision(state, { type: "enter" }, time);
    play(state, time, Math.min(ms, 3000), "opening" + i, ms >= 3000 ? 3000 : undefined);
    state = JSON.parse(JSON.stringify(state)); // Перезапуск фонового процесса.
    if (ms > 3000) play(state, time + 3000, ms - 3000, "opening" + i);
  }
  const row = analytics.day(state, date);
  assert.deepEqual([row.attempts, row.views, row.ms, row.viewedMs, row.averageViewMs], [3, 2, 14000, 12000, 6000]);
  assert.equal(analytics.report(state).totals.averageViewMs, 6000);
  assert.equal(analytics.report(fresh()).totals.averageViewMs, null);
});

test("hour and day boundaries distribute time and a midnight view keeps its full duration", () => {
  const state = fresh();
  const midnight = SK.midnightAfter(noon);
  const tomorrow = SK.offset(date, 1);
  play(state, noon - 1000, 2000, "short");
  play(state, midnight - 2000, 4000, "crosses", 3000);
  const yesterday = analytics.day(state, date);
  const today = analytics.day(state, tomorrow);
  assert.deepEqual(yesterday.hours, { 11: 1000, 12: 1000, 23: 2000 });
  assert.deepEqual(today.hours, { 0: 2000 });
  assert.equal(today.averageViewMs, 4000);
  assert.equal(yesterday.views, 0);
  assert.equal(analytics.report(state).sessions.length, 2);
  assert.equal(analytics.report(state, { from: tomorrow, to: tomorrow }).sessions[0].ms, 2000);
  SK.removeHistory(state, SK.historyFilter({ from: date, to: date }));
  assert.equal(analytics.day(state, date).status, "missing");
  assert.equal(analytics.report(state).totals.ms, 2000);
});

test("session boundaries follow active playback across tabs, with a five-minute default", () => {
  for (const gap of [299000, 300000]) {
    const state = fresh({ breakMinutes: 1 }); // Одной длительности недостаточно для включения перерыва.
    play(state, noon, 2000, "first");
    play(state, noon + 2000 + gap, 3000, "second", 3000, 2);
    assert.deepEqual(analytics.report(state).sessions.map(session => session.ms),
      gap === 300000 ? [2000, 3000] : [5000]);
  }
  const state = fresh({ breakAfterCount: 1, breakMinutes: 1 });
  play(state, noon, 3000, "last", 3000);
  limits.boundary(state, noon + 4000, "last");
  play(state, noon + 63000, 1000, "too-early");
  play(state, noon + 64000, 1000, "after-break");
  assert.deepEqual(analytics.report(state).sessions.map(session => session.ms), [3000, 1000]);
});

test("calendar and completed weeks distinguish zero from missing data", () => {
  const state = fresh();
  const today = "2026-12-23"; // Среда.
  SK.bucket(state, "2026-12-07", "observe").ms = 60 * minute;
  SK.bucket(state, "2026-12-14", "observe").ms = 45 * minute;
  SK.bucket(state, "2026-12-21", "observe").ms = 90 * minute;
  SK.bucket(state, "2026-12-22", "observe");
  const comparison = analytics.completedWeeks(state, today);
  assert.deepEqual([comparison.changeMs, comparison.changePercent], [-15 * minute, -25]);
  assert.deepEqual([comparison.recent.days[0].date, comparison.recent.days[6].date], ["2026-12-14", "2026-12-20"]);
  const week = analytics.week(state, today);
  assert.equal(week.days.length, 7);
  assert.equal(week.ms, 90 * minute);
  assert.equal(week.days.at(-2).status, "inactive");
  assert.equal(week.days.at(-1).status, "missing");
  state.days["2026-12-07"].observe.ms = 0;
  assert.equal(analytics.completedWeeks(state, today).changePercent, null);
  assert.equal(analytics.completedWeeks(state, today).changeMs, 45 * minute);
});

test("limit snapshots retain violations, exact equality succeeds and gaps break the streak", () => {
  const state = fresh({ dailyLimit: 1 });
  for (const i of [0, 1]) {
    const at = +new Date(SK.offset(date, i) + "T12:00:00");
    play(state, at, 3000, "view" + i, 3000);
  }
  const exceededDate = SK.offset(date, 2);
  const at = +new Date(exceededDate + "T12:00:00");
  state.config = SK.settings({ dailyLimit: 2 });
  play(state, at, 3000, "one", 3000);
  state.activeProfileId = "rest";
  play(state, at + 4000, 3000, "two", 3000);
  state.config = SK.settings({ goals: { count: { enabled: true, startDate: date, days: 1, start: 2, target: 1 } } });
  analytics.trackLimits(state, exceededDate);
  state.config = SK.settings({ dailyLimit: 5 });
  analytics.trackLimits(state, exceededDate);
  state.config = SK.settings({ dailyLimit: 1 });
  for (const i of [3, 4, 5]) {
    const start = +new Date(SK.offset(date, i) + "T12:00:00");
    play(state, start, 3000, "view" + i, 3000);
  }
  const result = analytics.report(state);
  assert.equal(result.totals.compliantDays, 5);
  assert.equal(result.totals.longestStreak, 3);
  const row = analytics.day(state, exceededDate);
  assert.equal(row.withinLimits, false);
  assert.ok(row.limits.some(rule => rule.countGoal && rule.count === 1));
  assert.deepEqual(row.profiles, { "profile:study": { ms: 3000, views: 1 }, "profile:rest": { ms: 3000, views: 1 } });
  assert.equal(row.ms, 6000);
  assert.equal(analytics.day(state, SK.offset(date, 7)).withinLimits, null);
  const noLimits = fresh();
  play(noLimits, noon, 3000, "view", 3000);
  assert.equal(analytics.day(noLimits, date).withinLimits, null);
  const first = SK.expiredFilter(3, SK.offset(date, 5));
  SK.removeHistory(state, first);
  assert.equal(analytics.report(state).totals.longestStreak, 3);
  assert.deepEqual(Object.keys(state.analyticsDays).sort(), [3, 4, 5].map(i => SK.offset(date, i)));
});

test("CSV shares period totals with the report and omits unavailable detail and private fields", () => {
  const state = fresh();
  state.telegram = { botToken: "secret", chatId: "private" };
  state.legacy[date] = { attempts: 2, grants: 1 };
  Object.assign(SK.bucket(state, date, "observe"), { ms: 4000, views: 1, url: "hidden" });
  play(state, SK.midnightAfter(noon), 3000, "private-key", 3000);
  const report = analytics.report(state, { from: date, to: date });
  assert.equal(report.days[0].averageViewMs, null);
  const [header, line] = analytics.csv(report).trimEnd().split("\r\n").map(row => row.split(","));
  const row = Object.fromEntries(header.map((key, index) => [key, line[index]]));
  assert.equal(row.date, date);
  assert.deepEqual([row.playback_ms, row.views, row.attempts, row.prior_grants, row.mean_view_ms],
    [report.totals.ms.toString(), "1", "2", "1", ""]);
  assert.doesNotMatch(analytics.csv(analytics.report(state)), /secret|private|hidden/);
  assert.equal(analytics.csv(analytics.report(fresh())).trimEnd().split("\r\n").length, 1);
});
