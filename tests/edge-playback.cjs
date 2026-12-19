const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const SK = require("../core.js");
const SKProfiles = require("../profiles.js");
const { withBrowser, withProfile } = require("./edge.cjs");
const fixtureAudio = require("./playback-fixture.cjs");

async function scenario(popup, send) {
  await send("selectProfile", { id: "observe" });
  const context = popup.context();
  const first = await context.newPage();
  const cdp = await context.newCDPSession(first);
  let extensionContext;
  cdp.on("Runtime.executionContextCreated", ({ context: world }) => {
    if (world.auxData?.type === "isolated" && world.origin.startsWith("chrome-extension://")) {
      extensionContext = world.id;
    }
  });
  await cdp.send("Runtime.enable");
  const audio = fixtureAudio();
  await first.route("https://www.youtube.com/**", route => {
    if (new URL(route.request().url()).pathname === "/test.wav") {
      return route.fulfill({ contentType: "audio/wav", body: audio });
    }
    return route.fulfill({ contentType: "text/html", body:
      '<!doctype html><video muted loop width="320" height="180" src="/test.wav"></video>' });
  });
  const day = SK.dateKey();
  const stats = async () => {
    const { days, profileDays } = await send("read");
    const row = days[day];
    return { ms: SK.total(row, "ms"), views: SK.total(row, "views"),
      attempts: SK.total(row, "attempts"), profiles: profileDays[day] };
  };
  async function until(predicate) {
    for (let i = 0; i < 110; i++) {
      const current = await stats();
      if (predicate(current)) return current;
      await delay(50);
    }
    assert.fail("Journal did not reach expected state: " + JSON.stringify(await stats()));
  }
  const video = first.locator("video");
  await first.goto("https://www.youtube.com/shorts/A");
  await first.bringToFront();
  await first.waitForFunction(() => document.hasFocus() && !document.hidden);
  await until(s => s.attempts === 1);
  await video.evaluate(media => media.play());
  await delay(10000);
  await video.evaluate(media => media.pause());
  const active = await until(s => s.ms >= 9000);
  assert.ok(active.ms <= 10600, JSON.stringify(active));
  assert.equal(active.views, 1, "The same opening looped multiple times");
  assert.deepEqual(active.profiles["profile:observe"], { ms: active.ms, views: 1 });
  await delay(5000);
  assert.equal((await stats()).ms, active.ms, "Paused playback");

  // В безоконном Edge фоновые вкладки могут сохранять фокус. Меняем сигнал
  // фокуса только в изолированном контексте расширения, оставляя медиа реальным.
  assert.ok(extensionContext, "Content script execution context");
  async function focus(expression) {
    const result = await cdp.send("Runtime.evaluate", { contextId: extensionContext, expression });
    assert.equal(result.exceptionDetails, undefined);
  }
  await focus("document.hasFocus = () => false; window.dispatchEvent(new Event('blur'))");
  await video.evaluate(media => media.play());
  await delay(5000);
  await video.evaluate(media => media.pause());
  assert.equal((await stats()).ms, active.ms, "Background playback");

  await focus("delete document.hasFocus");
  await first.evaluate(() => {
    history.pushState({}, "", "/shorts/B");
    document.dispatchEvent(new Event("yt-navigate-finish"));
  });
  await until(s => s.attempts === 2);
  await video.evaluate(media => media.play());
  await delay(1100);
  await video.evaluate(media => media.pause());
  assert.equal((await stats()).views, 1);
  await first.evaluate(() => history.back());
  await until(s => s.attempts === 3);
  await video.evaluate(media => media.play());
  await until(s => s.views === 2);
  await video.evaluate(media => media.pause());

  const updated = await send("saveProfile", {
    name: "Наблюдение для проверки", activate: true,
    settings: { ...SKProfiles.base, mode: "observe" }
  });
  const profileKey = "profile:" + updated.activeProfileId;
  await video.evaluate(media => media.play());
  await delay(1100);
  await video.evaluate(media => media.pause());
  const switched = await until(s => s.profiles[profileKey]?.ms > 0);
  assert.equal(switched.views, 2, "Changing profile does not start a new opening");
  assert.equal(switched.attempts, 3);
  assert.equal(SK.total(switched.profiles, "ms"), switched.ms);

  await first.evaluate(() => {
    history.pushState({}, "", "/watch?v=regular");
    document.dispatchEvent(new Event("yt-navigate-finish"));
  });
  await delay(300);
  const regular = await stats();
  await video.evaluate(media => media.play());
  await delay(3300);
  await video.evaluate(media => media.pause());
  assert.deepEqual(await stats(), regular, "Regular YouTube video");
  console.log("OK: 10 s active, 5 s paused, 5 s background, loops, SPA navigation, back and ordinary video");
}

withProfile(profile => withBrowser(profile, scenario)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
