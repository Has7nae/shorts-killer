const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const SK = require("../core.js");
const SKProfiles = require("../profiles.js");
const { withBrowser, withProfile } = require("./edge.cjs");
const fixtureAudio = require("./playback-fixture.cjs");

const host = "https://www.youtube.com";
const day = SK.dateKey();
const cards = '<ytd-video-renderer id="short-card"><a href="/shorts/example">Short</a></ytd-video-renderer>' +
  '<ytd-video-renderer id="normal-card"><a href="/watch?v=regular">Video</a></ytd-video-renderer>';
const fixture = '<!doctype html>' + cards + '<video muted loop width="320" height="180" src="/test.wav"></video>';

async function scenario(popup, send) {
  const context = popup.context();
  const audio = fixtureAudio();
  await context.route(host + "/**", route => new URL(route.request().url()).pathname === "/test.wav" ?
    route.fulfill({ contentType: "audio/wav", body: audio }) :
    route.fulfill({ contentType: "text/html", body: fixture }));
  const site = await context.newPage();
  const video = site.locator("video");
  const dialog = site.locator("#sk-pause[open]");
  const proceed = dialog.locator("button").last();
  const open = name => site.goto(host + "/shorts/" + name);
  const title = () => dialog.locator("h2").textContent();
  const settings = patch => send("saveProfile", {
    name: "Проверка этапа 05", activate: true, settings: { ...SKProfiles.base, ...patch }
  });
  async function seed(days, session) {
    await popup.evaluate(async ({ day, days, session }) => {
      const { journal } = await chrome.storage.local.get("journal");
      journal.days[day] = days;
      delete journal.lastDailyView;
      delete journal.session;
      if (session) journal.session = session;
      await chrome.storage.local.set({ journal });
    }, { day, days, session });
  }

  await settings({ timerSeconds: 2 });
  await open("timer");
  await dialog.waitFor();
  assert.equal(await title(), "Пауза перед просмотром");
  assert.ok(await proceed.isDisabled());
  await video.evaluate(media => { media.play().catch(() => {}); });
  await delay(350);
  assert.equal(await video.evaluate(media => media.paused), true);
  assert.equal((await send("read")).days[day].soft.ms, 0);
  await proceed.click();
  await dialog.waitFor({ state: "detached" });

  for (const question of ["reflect", "choice", "text"]) {
    await settings({ question });
    await open(question);
    await dialog.waitFor();
    if (question === "reflect") assert.ok(await proceed.isEnabled());
    if (question === "choice") {
      assert.ok(await proceed.isDisabled());
      await dialog.locator("select").selectOption({ label: "Скучно" });
    }
    if (question === "text") {
      await dialog.locator('input[type="text"]').fill("   ");
      assert.ok(await proceed.isDisabled());
      await dialog.locator('input[type="text"]').fill("Мой ответ для теста");
    }
    assert.ok(await proceed.isEnabled());
    await proceed.click();
    await dialog.waitFor({ state: "detached" });
  }
  assert.doesNotMatch(JSON.stringify(await send("read")), /Мой ответ для теста/);

  await settings({ question: "choice", timerSeconds: 2 });
  await open("both");
  await dialog.waitFor();
  await dialog.locator("select").selectOption({ label: "По привычке" });
  assert.ok(await proceed.isDisabled());
  await proceed.click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual((await send("read")).analyticsDays[day].reasons, { bored: 1, habit: 1 });
  await open("exit");
  await dialog.waitFor();
  await site.keyboard.press("Escape");
  await site.waitForURL(host + "/");

  await settings({ hideShortsEverywhere: true });
  for (const path of ["/", "/results?search_query=test", "/feed/subscriptions"]) {
    await site.goto(host + path);
    await site.locator("html[data-sk-hide]").waitFor({ state: "attached" });
    assert.equal(await site.locator("#short-card").isVisible(), false);
    assert.ok(await site.locator("#normal-card").isVisible());
  }
  await open("hidden-cards-only");
  await video.evaluate(media => media.play());
  await site.waitForFunction(() => document.querySelector("video").currentTime > .4);
  assert.equal(await dialog.count(), 0);
  await settings({ mode: "hard", hideShortsEverywhere: true });
  await site.waitForURL(host + "/"); // Сначала завершается переход из уже открытого Shorts.
  await Promise.all([
    site.waitForRequest(host + "/shorts/blocked-direct"),
    site.goto(host + "/shorts/blocked-direct", { waitUntil: "commit" }).catch(error => {
      if (!error.message.includes("net::ERR_ABORTED")) throw error;
    })
  ]);
  await site.waitForURL(host + "/");
  await site.goto(host + "/watch?v=regular");
  await video.evaluate(media => media.play());
  await site.waitForFunction(() => document.querySelector("video").currentTime > .4);
  await site.goto(host + "/");

  await settings({ dailyLimit: 10 });
  await seed({ observe: { views: 9, ms: 27000 } });
  const contender = await context.newPage();
  await contender.goto(host + "/shorts/another-candidate");
  await open("tenth");
  await site.bringToFront();
  await video.evaluate(media => media.play());
  await contender.getByText("Все доступные ролики просмотрены.").waitFor();
  await site.waitForFunction(() => document.querySelector("video").currentTime > 3.5);
  assert.equal(await dialog.count(), 0, "The tenth video can finish");
  await contender.close();
  await dialog.waitFor({ timeout: 5000 });
  assert.equal(await title(), "Дневной лимит исчерпан");
  assert.match(await dialog.textContent(), /Все доступные ролики просмотрены/);
  assert.equal(await video.evaluate(media => media.paused), true);
  await open("eleventh");
  await dialog.waitFor();
  assert.match(await dialog.textContent(), /Просмотров: 10/);
  await dialog.getByRole("button", { name: "На главную YouTube" }).click();
  await site.waitForURL(host + "/");

  await settings({ dailyLimit: 10, dailyMinutes: 1 });
  await seed({ observe: { views: 9, ms: 56500 } });
  const alreadyOpen = await context.newPage();
  await alreadyOpen.goto(host + "/shorts/already-open");
  await site.bringToFront();
  await open("time-on-last-view");
  await video.evaluate(media => media.play());
  await dialog.waitFor({ timeout: 5500 });
  assert.match(await dialog.textContent(), /Время просмотра закончилось/);
  assert.match(await dialog.textContent(), /Просмотров: 10/);
  const stoppedAt = await video.evaluate(media => media.currentTime);
  assert.ok(stoppedAt >= 3 && stoppedAt <= 4, "Time cutoff: " + stoppedAt);
  assert.equal(SK.total((await send("read")).days[day], "ms"), 60000);
  const otherDialog = alreadyOpen.locator("#sk-pause[open]");
  await otherDialog.getByText("Время просмотра закончилось.").waitFor();
  await alreadyOpen.close();
  await site.goto(host + "/");

  await settings({ breakAfterCount: 1, breakMinutes: 1 });
  await seed({});
  await open("break-by-count");
  await video.evaluate(media => media.play());
  await site.waitForFunction(() => document.querySelector("video").currentTime > 3.5);
  assert.equal(await dialog.count(), 0);
  await dialog.waitFor({ timeout: 5000 });
  assert.equal(await title(), "Время передохнуть");
  const second = await context.newPage();
  await second.goto(host + "/shorts/another-tab");
  await second.locator("#sk-pause[open] h2").waitFor();
  assert.equal(await second.locator("#sk-pause h2").textContent(), "Время передохнуть");
  await second.close();
  await site.goto(host + "/");

  await settings({ breakAfterMinutes: 1, breakMinutes: 1 });
  await seed({}, { ms: 58500, views: 0, lastAt: Date.now(), until: 0, finish: null });
  await open("break-by-time");
  await video.evaluate(media => media.play());
  await dialog.waitFor({ timeout: 4100 });
  assert.equal(await title(), "Время передохнуть");
  const breakAt = await video.evaluate(media => media.currentTime);
  assert.ok(breakAt >= 1 && breakAt < 2.5, "Break cutoff: " + breakAt);
  console.log("OK: timer and prompts, hiding, hard mode, last daily slot across tabs, daily cutoff and both break triggers");
}

withProfile(async profile => {
  await withBrowser(profile, scenario);
  await withBrowser(profile, async (popup, send) => {
    const state = await send("read");
    assert.ok(state.session.until > Date.now(), "The break survives an Edge restart");
    const site = await popup.context().newPage();
    await site.route(host + "/**", route => route.fulfill({ contentType: "text/html", body: "<title>Test</title>" }));
    await site.goto(host + "/shorts/restart-during-break");
    await site.locator("#sk-pause[open]").waitFor();
    assert.equal(await site.locator("#sk-pause h2").textContent(), "Время передохнуть");
    console.log("OK: a running break survives an Edge restart");
  });
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
