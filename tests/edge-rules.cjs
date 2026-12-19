const assert = require("node:assert/strict");
const SK = require("../core.js");
const { withBrowser, withProfile } = require("./edge.cjs");
const fixtureAudio = require("./playback-fixture.cjs");

const host = "https://www.youtube.com";
const today = SK.dateKey();
const startDate = SK.offset(today, -10);

async function scenario(popup, send) {
  await send("selectProfile", { id: "observe" });
  await popup.reload();
  const [panel] = await Promise.all([popup.context().waitForEvent("page"), popup.click("#open-panel")]);
  popup = panel;
  await popup.locator('#panel-nav [data-screen="profiles-screen"]').click();
  await popup.click("#new-profile");
  await popup.fill("#profile-name", "Расписание и цели");
  for (const [label, value] of [["Пауза перед роликом, с", "1"], ["Минут просмотра в день", "60"],
    ["Роликов в день", "20"], ["Минут просмотра до перерыва", "10"], ["Роликов до перерыва", "10"],
    ["Длительность перерыва, мин", "5"]]) {
    await popup.getByText(label, { exact: true }).locator("input").fill(value);
  }
  await popup.selectOption("#profile-question", "reflect");
  await popup.getByText("Скрывать карточки Shorts", { exact: true }).locator("input").check();
  await popup.getByText("Расписание", { exact: true }).click();
  await popup.check("#schedule-enabled");
  const rule = popup.locator("#schedule-rules fieldset").first();
  for (const day of await rule.locator(".rule-days input").all()) await day.check();
  await rule.getByText("Начало", { exact: true }).locator("input").fill("18:00");
  await rule.getByText("Окончание", { exact: true }).locator("input").fill("20:00");
  await popup.getByText("Постепенное сокращение", { exact: true }).click();
  for (const [i, start, target] of [[0, 60, 15], [1, 20, 5]]) {
    const goal = popup.locator("#goal-fields fieldset").nth(i);
    await goal.getByRole("checkbox").check();
    await goal.getByText("Начальный лимит", { exact: true }).locator("input").fill(String(start));
    await goal.getByText("Целевой лимит", { exact: true }).locator("input").fill(String(target));
    await goal.locator('input[type="date"]').fill(startDate);
  }
  await popup.selectOption("#profile-protection", "fixed");
  await popup.getByText("Срок фиксации, ч", { exact: true }).locator("input").fill("30");
  await popup.click("#save-profile");
  const card = popup.locator("#profile-list article").filter({ hasText: "Расписание и цели" });
  await card.waitFor();
  const state = await send("read");
  const profile = state.profiles.find(item => item.name === "Расписание и цели");

  const context = popup.context();
  const site = await context.newPage();
  const audio = fixtureAudio();
  await site.route(host + "/**", route => new URL(route.request().url()).pathname === "/test.wav" ?
    route.fulfill({ contentType: "audio/wav", body: audio }) :
    route.fulfill({ contentType: "text/html", body:
      '<!doctype html><video muted loop width="320" height="180" src="/test.wav"></video>' }));
  const cdp = await context.newCDPSession(site);
  let extensionContext;
  cdp.on("Runtime.executionContextCreated", ({ context: world }) => {
    if (world.auxData?.type === "isolated" && world.origin.startsWith("chrome-extension://")) extensionContext = world.id;
  });
  await cdp.send("Runtime.enable");
  await site.goto(host + "/shorts/schedule-fixture");
  await site.bringToFront();
  await site.waitForFunction(() => document.hasFocus() && document.querySelector("video").readyState >= 2);
  assert.ok(extensionContext);
  const boundary = Date.now() + 5000;
  const offset = +new Date(today + "T18:00:00") - boundary;
  const worker = context.serviceWorkers().find(w => w.url().endsWith("/worker.js"));
  await worker.evaluate(value => {
    const original = Date.now.bind(Date);
    Date.now = () => original() + value;
  }, offset);
  const clock = await cdp.send("Runtime.evaluate", {
    contextId: extensionContext,
    expression: `{ const realNow = Date.now.bind(Date); Date.now = () => realNow() + (${offset}); }`
  });
  assert.equal(clock.exceptionDetails, undefined);
  const active = await send("selectProfile", { id: profile.id });
  assert.equal(active.config.goals.minutes.startDate, startDate);
  assert.equal(SK.daily(active.config, today).minutes, 45);
  assert.equal(SK.daily(active.config, today).count, 15);
  assert.ok(active.fixedUntil);
  await site.locator("#sk-pause[open] button").last().click();
  await site.evaluate(() => {
    const video = document.querySelector("video");
    return video.play().then(() => {
      video.addEventListener("pause", () => { document.body.dataset.pausedAt = Date.now(); }, { once: true });
    });
  });
  await site.getByRole("heading", { name: "Shorts недоступны по расписанию" }).waitFor({ timeout: 8000 });
  const pausedAt = Number(await site.locator("body").getAttribute("data-paused-at"));
  assert.ok(pausedAt >= boundary - 20 && pausedAt <= boundary + 1000, JSON.stringify({ pausedAt, boundary }));
  assert.ok(await site.locator("video").evaluate(video => video.paused));
  assert.equal((await send("read")).activeProfileId, profile.id);
  await popup.reload();
  await popup.locator('#panel-nav [data-screen="profiles-screen"]').click();
  assert.ok(await popup.locator(".profile-item").filter({ hasText: "Расписание и цели" })
    .getByRole("button", { name: "Редактировать" }).isDisabled());
  assert.ok(await popup.locator("#active-profile").isDisabled());
  console.log("OK: panel schedule and goals, protected profile and schedule cutoff");
}

withProfile(async profile => {
  await withBrowser(profile, scenario);
  await withBrowser(profile, async (popup, send) => {
    const state = await send("read");
    assert.equal(state.config.scheduleEnabled, true);
    assert.deepEqual(SK.daily(state.config, today), { minutes: 45, count: 15 });
    assert.deepEqual([state.config.timerSeconds, state.config.question, state.config.hideShortsEverywhere,
      state.config.breakAfterMinutes, state.config.breakAfterCount, state.config.breakMinutes], [1, "reflect", true, 10, 10, 5]);
    console.log("OK: schedule and both goals survive an Edge restart");
  });
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
