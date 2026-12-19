const assert = require("node:assert/strict");
const test = require("node:test");
const SK = require("../core.js");
const SKProfiles = require("../profiles.js");
const SKRules = require("../rules.js");
const limits = require("../limits.js");

const at = (day, time) => +new Date(day + "T" + time + ":00");
const friday = "2026-12-18";
const saturday = SK.offset(friday, 1);
const config = (scheduleMode, schedule) => SK.settings({ scheduleEnabled: true, scheduleMode, schedule });

test("Friday night ban spans midnight, and a full Saturday can be blocked", () => {
  const overnight = config("block", [{ days: [5], start: 1380, end: 420 }]);
  assert.equal(SKRules.windowAt(overnight, at(friday, "22:59")).blocked, false);
  assert.deepEqual(SKRules.windowAt(overnight, at(friday, "23:30")), { blocked: true, next: at(saturday, "07:00") });
  assert.equal(SKRules.windowAt(overnight, at(saturday, "06:30")).blocked, true);
  assert.equal(SKRules.windowAt(overnight, at(saturday, "07:00")).blocked, false);
  const full = config("block", [{ days: [6], start: 0, end: 1440 }]);
  assert.equal(SKRules.windowAt(full, at(saturday, "00:00")).blocked, true);
  assert.equal(SKRules.windowAt(full, at(saturday, "23:59")).blocked, true);
  assert.equal(SKRules.windowAt(full, at(SK.offset(saturday, 1), "00:00")).blocked, false);
});

test("allowed windows can overlap and leave a gap between them", () => {
  const windows = config("allow", [
    { days: [5], start: 1080, end: 1150 }, { days: [5], start: 1140, end: 1200 },
    { days: [5], start: 1260, end: 1320 }
  ]);
  assert.equal(SKRules.windowAt(windows, at(friday, "17:59")).blocked, true);
  assert.deepEqual(SKRules.windowAt(windows, at(friday, "18:00")), { blocked: false, next: at(friday, "20:00") });
  assert.equal(SKRules.windowAt(windows, at(friday, "20:00")).blocked, true);
  assert.equal(SKRules.windowAt(windows, at(friday, "21:00")).blocked, false);
  assert.equal(SKRules.windowAt({ ...windows, scheduleEnabled: false }, at(friday, "17:59")).blocked, false);
  assert.equal(SKRules.windowAt({ ...windows, mode: "observe" }, at(friday, "17:59")).blocked, false);
});

test("schedule follows local time through skipped and repeated clocks", () => {
  const saved = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    const spring = config("allow", [{ days: [0], start: 135, end: 195 }]);
    const instant = text => +new Date(text);
    assert.deepEqual(SKRules.windowAt(spring, instant("2026-03-08T06:59:00Z")),
      { blocked: true, next: instant("2026-03-08T07:00:00Z") });
    assert.equal(SKRules.windowAt(spring, instant("2026-03-08T07:00:00Z")).blocked, false);
    const autumn = config("block", [{ days: [0], start: 75, end: 105 }]);
    for (const utcHour of ["05", "06"]) {
      assert.equal(SKRules.windowAt(autumn, instant("2026-11-01T" + utcHour + ":20:00Z")).blocked, true);
      assert.equal(SKRules.windowAt(autumn, instant("2026-11-01T" + utcHour + ":50:00Z")).blocked, false);
    }
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
});

test("playback crossing a schedule boundary stops charging immediately", () => {
  const state = SK.migrate({}, friday);
  state.config = config("allow", [{ days: [5], start: 1080, end: 1200 }]);
  state.activeProfileId = "test";
  const cutoff = at(friday, "20:00");
  const stop = limits.playback(state, {
    mode: "soft", profileId: "test", start: cutoff - 3200, end: cutoff + 500,
    opening: "first", viewedAt: cutoff - 200
  }, cutoff + 500);
  assert.equal(stop.reason, "schedule");
  assert.equal(SK.total(state.days[friday], "ms"), 3200);
  assert.equal(SK.used(state, friday), 1);
  assert.equal(limits.status(state, cutoff, "other-tab").reason, "schedule");
});

function goals(startDate = friday) {
  return {
    minutes: { enabled: true, start: 60, target: 15, days: 30, startDate },
    count: { enabled: true, start: 20, target: 5, days: 30, startDate }
  };
}

test("all eight goal milestones round up from the initial values", () => {
  const settings = { dailyMinutes: 45, dailyLimit: 12, goals: goals() };
  const expected = [[0,60,20], [5,53,18], [10,45,15], [15,38,13],
    [20,30,10], [25,23,8], [30,15,5], [31,15,5]];
  assert.deepEqual(SKRules.daily(settings, SK.offset(friday, -1)), { minutes: 45, count: 12 });
  for (const [days, minutes, count] of expected) {
    assert.deepEqual(SKRules.daily(settings, SK.offset(friday, days)), { minutes, count });
  }
  const independent = goals();
  independent.count.enabled = false;
  assert.deepEqual(SKRules.daily({ ...settings, goals: independent }, friday), { minutes: 60, count: 12 });
  const calendar = goals("2026-03-07");
  assert.equal(SKRules.daily({ goals: calendar }, "2026-03-12").minutes, 53);
});

test("profile switch and restart preserve start dates; zero goal means exhausted", () => {
  const state = SK.migrate({}, friday);
  SKProfiles.init(state, false);
  const settings = { ...SKProfiles.base, goals: goals() };
  SKProfiles.change(state, { type: "saveProfile", name: "Цель", settings, activate: true }, friday, SK);
  const id = state.activeProfileId;
  SKProfiles.change(state, { type: "selectProfile", id: "observe" }, friday, SK);
  const resumed = JSON.parse(JSON.stringify(state));
  const later = SK.offset(friday, 10);
  SKProfiles.change(resumed, { type: "selectProfile", id }, later, SK);
  assert.deepEqual(SK.remaining(resumed, later), { ms: 45 * 60000, views: 15 });
  assert.deepEqual(SK.remaining(resumed, SK.offset(friday, 31)), { ms: 15 * 60000, views: 5 });

  resumed.config.goals = { count: { enabled: true, start: 5, target: 0, days: 2, startDate: friday } };
  assert.equal(limits.status(resumed, at(later, "12:00"), "opening").reason, "dailyCount");
  resumed.config.goals = { minutes: { enabled: true, start: 5, target: 0, days: 2, startDate: friday } };
  assert.equal(limits.status(resumed, at(later, "12:00"), "opening").reason, "dailyTime");
});

test("invalid intervals and goals are rejected, unusual durations require confirmation", () => {
  assert.throws(() => SKRules.scheduleSettings({ scheduleEnabled: true }), /Добавь/);
  assert.throws(() => SKRules.scheduleSettings({ scheduleEnabled: true, schedule: [{ days: [1], start: 30, end: 30 }] }));
  assert.throws(() => SKRules.goalSettings({ goals: { count: { ...goals().count, startDate: "2026-02-31" } } }));
  assert.throws(() => SKRules.goalSettings({ goals: { count: { ...goals().count, target: 21 } } }));
  const state = SK.migrate({}, friday);
  SKProfiles.init(state, false);
  const configured = goals();
  configured.count.days = 366;
  const message = { type: "saveProfile", name: "Цель", settings: { ...SKProfiles.base, goals: configured } };
  assert.throws(() => SKProfiles.change(state, message, friday, SK), /Подтверди/);
  SKProfiles.change(state, { ...message, confirmed: true }, friday, SK);
  assert.equal(state.profiles[0].settings.goals.count.days, 366);
});
