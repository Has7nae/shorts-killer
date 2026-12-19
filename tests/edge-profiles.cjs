const assert = require("node:assert/strict");
const SK = require("../core.js");
const { withBrowser, withProfile } = require("./edge.cjs");

async function scenario(profile) {
  let saved, fixedUntil;
  await withBrowser(profile, async (page, send) => {
    await page.waitForSelector("#profiles-screen");
    assert.equal(await page.locator("#profile-list article").count(), 5);
    await page.getByRole("button", { name: "Настроить копию" }).nth(1).click();
    const timer = page.getByText("Пауза перед роликом, с", { exact: true }).locator("input");
    await timer.fill("-1");
    assert.equal(await timer.evaluate(input => input.validity.rangeUnderflow), true);
    await timer.fill("300");
    await page.click("#save-profile");
    await page.waitForSelector("#profile-confirm");
    await page.click("#change-values");
    assert.equal((await send("read")).activeProfileId, null);
    await page.click("#save-profile");
    await page.click("#confirm-values");
    await page.waitForSelector("#active-profile");
    let state = await send("read");
    saved = state.activeProfileId;
    assert.equal(state.config.timerSeconds, 300);

    const site = await page.context().newPage();
    await site.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<title>Test</title>" }));
    await site.goto("https://www.youtube.com/shorts/test");
    await site.waitForSelector("#sk-pause[open]");
    await page.selectOption("#active-profile", "observe");
    await site.waitForSelector("#sk-pause", { state: "detached" });
    await page.selectOption("#active-profile", saved);
    await site.waitForSelector("#sk-pause[open]");
    assert.equal((await send("read")).days[SK.dateKey()].soft.attempts, 1);

    await page.click("#manage-profiles");
    await page.waitForSelector("#profiles-screen");
    await page.click("#new-profile");
    await page.fill("#profile-name", "Для учёбы");
    await page.click("#save-profile");
    const card = page.locator("#profile-list article").filter({ hasText: "Для учёбы" });
    await card.getByRole("button", { name: "Редактировать" }).click();
    await page.fill("#profile-name", "В будни");
    await page.click("#save-profile");
    await page.locator("#profile-list article").filter({ hasText: "В будни" })
      .getByRole("button", { name: "Выбрать" }).click();
    await page.waitForSelector("#active-profile");
    await page.click("#manage-profiles");
    page.once("dialog", dialog => dialog.accept());
    await page.locator("#profile-list article").filter({ hasText: "В будни" })
      .getByRole("button", { name: "Удалить" }).click();
    await page.getByRole("heading", { name: "В будни", exact: true }).waitFor({ state: "detached" });
    state = await send("read");
    assert.equal(state.activeProfileId, "observe");
    await send("selectProfile", { id: saved });
  });
  await withBrowser(profile, async (page, send) => {
    await page.waitForSelector("#active-profile");
    const state = await send("read");
    assert.equal(state.activeProfileId, saved);
    assert.equal(state.config.timerSeconds, 300);
    assert.equal(state.profiles.length, 1);
    await page.click("#manage-profiles");
    const active = page.locator("#profile-list article").filter({ hasText: "Активный профиль" });
    await active.getByRole("button", { name: "Редактировать" }).click();
    await page.selectOption("#profile-protection", "fixed");
    await page.getByText("Срок фиксации, ч", { exact: true }).locator("input").fill("30");
    await page.click("#save-profile");
    await page.click("#confirm-values"); // Пауза 300 с уже выше рекомендации.
    await page.getByText(/Фиксация настроек действует до/).waitFor();
    fixedUntil = (await send("read")).fixedUntil;
    assert.ok(fixedUntil > SK.midnightAfter(Date.now()));
    assert.ok(await active.getByRole("button", { name: "Редактировать" }).isDisabled());
    assert.ok(await active.getByRole("button", { name: "Удалить" }).isDisabled());
    assert.ok(await page.locator("#profile-list button").filter({ hasText: /^Выбрать$/ }).first().isDisabled());
    await page.click("#new-profile");
    await page.fill("#profile-name", "Запасной профиль");
    await page.click("#save-profile");
    await page.getByRole("heading", { name: "Запасной профиль" }).waitFor();
    await page.click("#back");
    assert.ok(await page.locator("#active-profile").isDisabled());
    await page.click("#options");
    await page.selectOption("#theme", "dark");
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await page.waitForSelector("#active-profile");
    assert.equal((await send("read")).config.theme, "dark");
  });
  await withBrowser(profile, async (page, send) => {
    await page.waitForSelector("#active-profile");
    assert.ok(await page.locator("#active-profile").isDisabled());
    assert.equal((await send("read")).fixedUntil, fixedUntil);
    await page.getByText(/Фиксация настроек действует до/).waitFor();
  });
}

async function migration(profile) {
  const day = SK.dateKey();
  const journal = SK.migrate({ settings: { dailyLimit: 5, timerSeconds: 17 } }, day);
  delete journal.schemaVersion;
  delete journal.retentionDays;
  delete journal.config.theme;
  Object.assign(SK.bucket(journal, day, "soft"), { grants: 2, ms: 12345 });
  const seed = { journal, telegram: { botToken: "test-token", chatId: "test-chat" } };
  async function check(page, send) {
    await page.waitForSelector("#active-profile");
    const state = await send("read");
    assert.equal(state.activeProfileId, "legacy-0.9");
    assert.equal(state.profiles.length, 1);
    assert.equal(state.profiles[0].name, "Мои настройки 0.9.0");
    assert.equal(state.config.timerSeconds, 17);
    assert.equal(state.config.dailyLimit - SK.used(state, day), 3);
    assert.equal(state.days[day].soft.ms, 12345);
    const telegram = await page.evaluate(async () => (await chrome.runtime.sendMessage({ type: "read" })).telegram);
    assert.deepEqual(telegram, seed.telegram);
  }
  await withBrowser(profile, check, seed);
  await withBrowser(profile, check);
}

(async () => {
  await withProfile(scenario);
  await withProfile(migration);
  console.log("OK: onboarding, profile editing, tab updates, fixed protection, restart and 0.9.0 data migration");
})().catch(error => { console.error(error); process.exitCode = 1; });
