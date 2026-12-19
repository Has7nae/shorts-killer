// Демонстрация на локальном плеере. Передай папку распакованного архива.
const assert = require("node:assert/strict");
const path = require("node:path");
const SK = require("../core.js");
const SKProfiles = require("../profiles.js");
const { withBrowser, withProfile } = require("./edge.cjs");
const fixtureAudio = require("./playback-fixture.cjs");

const extensionPath = process.argv[2] ? path.resolve(process.argv[2]) : undefined;
const host = "https://www.youtube.com";
const day = SK.dateKey();
const timeout = 8000;

withProfile(profile => withBrowser(profile, async (popup, send) => {
  const version = await popup.evaluate(() => chrome.runtime.getManifest().version);
  assert.equal(version, "1.0.0");
  assert.equal((await send("read")).activeProfileId, null);
  const site = await popup.context().newPage();
  const worker = popup.context().serviceWorkers().find(entry => entry.url().endsWith("/worker.js"));
  const media = fixtureAudio();
  await site.route(host + "/**", route => new URL(route.request().url()).pathname === "/sample.wav" ?
    route.fulfill({ contentType: "audio/wav", body: media }) :
    route.fulfill({ contentType: "text/html", body: '<video muted loop width="450" height="250" src="/sample.wav"></video>' }));
  const player = site.locator("video");
  const dialog = site.locator("#sk-pause[open]");
  const read = async () => (await send("read")).days[day];
  const checkProfile = patch => send("saveProfile", { name: "Демонстрация", activate: true,
    settings: { ...SKProfiles.base, ...patch } });
  const open = async name => {
    await site.goto(host + "/shorts/" + name);
    await site.bringToFront();
  };
  const playUntil = time => site.waitForFunction(
    seconds => document.querySelector("video").currentTime >= seconds, time, { timeout });
  const screenshot = async (target, name) => {
    if (process.env.SK_DEMO_SHOTS) {
      await target.screenshot({ path: path.join(process.env.SK_DEMO_SHOTS, name + ".png") });
    }
  };

  await checkProfile({ dailyLimit: 1 });
  await open("short-opening");
  await player.evaluate(video => video.play());
  await playUntil(2);
  await player.evaluate(video => video.pause());
  assert.equal(SK.total(await read(), "attempts"), 1);
  assert.equal(SK.total(await read(), "views"), 0);
  assert.ok(SK.total(await read(), "ms") > 0);
  console.log("OK: 2-second opening adds time and no view");

  await open("counted-opening");
  await player.evaluate(video => video.play());
  await playUntil(3.6);
  assert.equal(SK.total(await read(), "views"), 1);
  await open("next-opening");
  await dialog.getByText("Все доступные ролики просмотрены.").waitFor({ timeout });
  await screenshot(dialog, "demo-count");
  console.log("OK: 3-second view spends the last slot and the next Short is blocked");

  await site.goto(host + "/");
  await checkProfile({ dailyMinutes: 1 });
  // Контрольное условие: из дня уже израсходовано 57 секунд.
  await worker.evaluate(async date => {
    const { journal } = await chrome.storage.local.get("journal");
    journal.days[date] = { soft: { attempts: 0, grants: 0, blocks: 0, exits: 0, views: 0, ms: 57000 } };
    delete journal.session;
    await chrome.storage.local.set({ journal });
  }, day);
  await open("time-limit");
  await player.evaluate(video => video.play());
  await dialog.getByText("Время просмотра закончилось.").waitFor({ timeout });
  assert.equal(SK.total(await read(), "ms"), 60000);
  assert.ok(await player.evaluate(video => video.paused));
  await screenshot(dialog, "demo-time");
  console.log("OK: time cap stops the current Short at 60 seconds of total usage");
}, undefined, extensionPath)).catch(error => { console.error(error); process.exitCode = 1; });
