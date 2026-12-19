// Проверка на общедоступном YouTube. Запуск с путём к браузеру первым аргументом.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const SK = require("../core.js");
const SKProfiles = require("../profiles.js");
const { withProfile } = require("./edge.cjs");

const root = require("node:path").resolve(__dirname, "..");
const host = "https://www.youtube.com";
const executablePath = process.argv[2];
const direct = process.argv[3] || host + "/shorts/0eC9lteHaeY?hl=en";
const timeout = 12000;

async function open(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout });
  if (new URL(page.url()).hostname === "consent.youtube.com") {
    // Временный профиль без входа. Отклоняем необязательные cookies.
    await page.getByRole("button", { name: "Reject all", exact: true }).click({ timeout });
    await page.waitForFunction(() => location.hostname === "www.youtube.com", null, { timeout });
  }
}

async function play(page, minimum = 0.6) {
  await page.bringToFront();
  try {
    await page.waitForFunction(() => [...document.querySelectorAll("video")].some(video => video.readyState >= 2),
      null, { timeout });
  } catch {
    const feedback = await page.locator("#movie_player .ytp-error-content-wrap").allTextContents();
    throw new Error("Плеер не загрузил видео" + (feedback.join("").trim() ? " · " + feedback.join("").trim() : ""));
  }
  await page.evaluate(() => {
    const video = document.querySelector("ytd-reel-video-renderer[is-active] video, video.html5-main-video");
    video.muted = true;
    video.play().catch(() => {});
  });
  try {
    await page.waitForFunction(seconds => [...document.querySelectorAll("video")].some(video =>
      !video.paused && video.currentTime >= seconds), minimum, { timeout });
  } catch {
    throw new Error("Позиция видео не продвинулась до " + minimum + " с.");
  }
}

async function scenario(profile) {
  assert.ok(executablePath, "Укажи путь к исполняемому файлу браузера");
  assert.ok(new URL(direct).origin === host && SK.shortId(new URL(direct).pathname),
    "Укажи прямую ссылку на YouTube Shorts");
  const context = await chromium.launchPersistentContext(profile, {
    executablePath, headless: true, locale: "en-US",
    args: ["--disable-extensions-except=" + root, "--load-extension=" + root,
      "--no-first-run", "--disable-background-networking", "--disable-sync"]
  });
  const failed = [];
  async function check(name, step) {
    try { await step(); console.log("OK", name); }
    catch (error) {
      failed.push(name);
      console.log("FAIL", name, "—", error.message.split("\n")[0]);
    }
  }
  try {
    const isWorker = worker => worker.url().startsWith("chrome-extension:") && worker.url().endsWith("/worker.js");
    const worker = context.serviceWorkers().find(isWorker) ??
      await context.waitForEvent("serviceworker", { predicate: isWorker, timeout });
    console.log("Browser", context.browser().version());
    const popup = await context.newPage();
    await popup.goto(new URL("popup.html", worker.url()).href);
    const send = async (type, options = {}) => {
      const result = await popup.evaluate(message => chrome.runtime.sendMessage(message), { type, ...options });
      assert.ok(result.ok, result.error);
      return result;
    };
    const { state: initial } = await send("read");
    assert.equal(initial.activeProfileId, null);
    console.log("OK clean installation and onboarding");
    const site = await context.newPage();
    const dialog = site.locator("#sk-pause[open]");
    await send("selectProfile", { id: "block" });
    await check("ordinary video playback with hard block active", async () => {
      await open(site, host + "/watch?v=jNQXAC9IVRw&hl=en");
      await play(site);
      assert.equal(await dialog.count(), 0);
      assert.deepEqual((await send("read")).state.days, {});
    });

    await send("selectProfile", { id: "observe" });
    {
      await send("saveProfile", { name: "Проверка YouTube", activate: true,
        settings: { ...SKProfiles.base, timerSeconds: 2, question: "reflect", dailyLimit: 1 } });
      await check("direct Short, timer, pause, choice and counted playback", async () => {
        await open(site, direct);
        await dialog.waitFor({ timeout });
        const proceed = dialog.locator("button").last();
        assert.ok(await proceed.isDisabled());
        assert.ok(await site.locator("video").evaluateAll(videos => videos.every(video => video.paused || video.ended)));
        await proceed.click({ timeout });
        await dialog.waitFor({ state: "detached", timeout });
        await play(site, 3.5);
        assert.equal(SK.total((await send("read")).state.days[SK.dateKey()], "views"), 1);
      });
      await check("scroll to next Short and shared limit in the second tab", async () => {
        const first = new URL(site.url()).pathname;
        await site.keyboard.press("ArrowDown");
        await site.waitForURL(url => !!SK.shortId(url.pathname) && url.pathname !== first, { timeout });
        await dialog.getByText("Дневной лимит исчерпан", { exact: true }).waitFor({ timeout });
        const another = await context.newPage();
        try {
          await open(another, direct);
          await another.getByText("Дневной лимит исчерпан", { exact: true }).waitFor({ timeout });
        } finally { await another.close(); }
      });
      await check("live switch to observation and hard redirect", async () => {
        await send("selectProfile", { id: "observe" });
        await dialog.waitFor({ state: "detached", timeout });
        await send("selectProfile", { id: "block" });
        await site.waitForURL(url => url.pathname === "/", { timeout });
      });
    }
    await check("time limit precision on the real player", async () => {
      await site.goto("about:blank");
      await send("saveProfile", { name: "Проверка времени", activate: true,
        settings: { ...SKProfiles.base, dailyMinutes: 1 } });
      await worker.evaluate(async day => {
        const { journal } = await chrome.storage.local.get("journal");
        journal.days[day] = { soft: { attempts: 0, grants: 0, views: 0, blocks: 0, exits: 0, ms: 57000 } };
        await chrome.storage.local.set({ journal });
      }, SK.dateKey());
      await open(site, direct);
      await play(site);
      await dialog.getByText("Время просмотра закончилось.", { exact: true }).waitFor({ timeout });
      const currentTime = await site.locator("video.html5-main-video").first().evaluate(video => video.currentTime);
      assert.equal(SK.total((await send("read")).state.days[SK.dateKey()], "ms"), 60000);
      console.log("Cutoff position", currentTime.toFixed(3), "s (3 s budget)");
      assert.ok(Math.abs(currentTime - 3) <= 1, "Cutoff exceeded 1 s tolerance");
      await site.goto("about:blank");
    });
    await check("management panel and themes", async () => {
      const panel = await context.newPage();
      await panel.goto(new URL("popup.html?panel=1", worker.url()).href);
      await panel.getByRole("button", { name: "Настройки", exact: true }).click();
      for (const theme of ["dark", "light", "system"]) {
        await panel.selectOption("#theme", theme);
        const expected = theme === "system" ? await panel.evaluate(() =>
          matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : theme;
        assert.equal(await panel.locator("html").getAttribute("data-sk-theme"), expected);
      }
    });
    await check("backup restoration", async () => {
      const { state: before } = await send("read");
      const { text } = await send("createBackup");
      await send("resetSettings", { confirmed: true });
      assert.equal((await send("read")).state.activeProfileId, null);
      await send("restoreBackup", { text, confirmed: true });
      const { state: after } = await send("read");
      assert.equal(after.activeProfileId, before.activeProfileId);
      assert.deepEqual(after.days, before.days);
    });
    if (failed.length) process.exitCode = 1;
  } finally { await context.close(); }
}

withProfile(scenario).catch(error => {
  console.error(error.message.split("\n")[0]);
  process.exitCode = 1;
});
