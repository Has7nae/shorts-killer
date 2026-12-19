const assert = require("node:assert/strict");
const SK = require("../core.js");
const SKProfiles = require("../profiles.js");
const { withBrowser, withProfile } = require("./edge.cjs");
const fixtureAudio = require("./playback-fixture.cjs");

const today = SK.dateKey();
const yesterday = SK.offset(today, -1);
const host = "https://www.youtube.com";

withProfile(profile => withBrowser(profile, async (popup, send) => {
  const state = await send("selectProfile", { id: "observe" });
  SK.bucket(state, yesterday, "observe");
  await popup.evaluate(journal => chrome.storage.local.set({ journal }), state);
  await popup.reload();
  const [panel] = await Promise.all([popup.context().waitForEvent("page"), popup.click("#open-panel")]);
  const nav = screen => panel.locator('#panel-nav [data-screen="' + screen + '"]').click();
  const site = await popup.context().newPage();
  await site.route(host + "/**", route => new URL(route.request().url()).pathname === "/test.wav" ?
    route.fulfill({ contentType: "audio/wav", body: fixtureAudio() }) :
    route.fulfill({ contentType: "text/html", body: '<video muted loop width="300" height="180" src="/test.wav"></video>' }));
  await site.goto(host + "/shorts/statistics");
  await site.bringToFront();
  await site.locator("video").evaluate(video => video.play());
  await site.waitForFunction(() => document.querySelector("video").currentTime > 3.5);
  await site.locator("video").evaluate(video => video.pause());
  await popup.bringToFront();
  await popup.waitForFunction(() => document.getElementById("views").textContent === "1");
  await panel.bringToFront();
  await panel.waitForFunction(() => document.getElementById("views").textContent === "1");
  await nav("analytics");
  await panel.fill("#analytics-from", yesterday);
  await panel.getByRole("button", { name: "Показать", exact: true }).click();
  await panel.getByText("Часы активности", { exact: true }).waitFor();
  assert.equal(await panel.locator("#hour-chart button").count(), 24);
  assert.equal(await panel.locator("#period-totals").getByText("Просмотры", { exact: true })
    .evaluate(el => el.nextElementSibling.textContent), "1");
  assert.equal(await panel.locator('[data-date="' + today + '"]').getAttribute("data-status"), "active");
  assert.ok(await panel.locator('#calendar-days [data-status="missing"]').count());
  await panel.fill("#calendar-month", yesterday.slice(0, 7));
  const empty = panel.locator('[data-date="' + yesterday + '"]');
  assert.equal(await empty.getAttribute("data-status"), "inactive");
  await empty.click();
  assert.match(await panel.locator("#calendar-detail").textContent(), /просмотров 0/);
  await panel.selectOption("#analytics-profile", "profile:observe");
  await panel.getByRole("button", { name: "Показать", exact: true }).click();
  await panel.getByText("Часы активности", { exact: true }).waitFor({ state: "hidden" });
  assert.match(await panel.locator("#period-title").textContent(), /Наблюдение/);
  await panel.selectOption("#analytics-profile", "");
  await panel.getByRole("button", { name: "Показать", exact: true }).click();
  await panel.getByText("Часы активности", { exact: true }).waitFor();
  await panel.setViewportSize({ width: 376, height: 680 });
  for (const [theme, scheme] of [["system", "dark"], ["light", "dark"], ["dark", "light"]]) {
    await panel.emulateMedia({ colorScheme: scheme });
    await nav("settings");
    await panel.selectOption("#theme", theme);
    await panel.locator("#settings .sk-primary").click();
    await nav("analytics");
    assert.equal(await panel.locator("html").getAttribute("data-sk-theme"), theme === "system" ? scheme : theme);
    assert.ok(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await send("saveProfile", { name: "Один ролик", activate: true, settings: { ...SKProfiles.base, dailyLimit: 1 } });
  await popup.reload();
  await nav("dashboard");
  await site.reload();
  await site.getByText("Осталось · Роликов: 0", { exact: true }).waitFor();
  assert.equal(await panel.locator("#limitInfo").textContent(), "Роликов: 0");
  assert.equal(await popup.locator("#limitInfo").textContent(), "Роликов: 0");
  console.log("OK: live totals and matching balances across three screens, calendar, period and profile filters, three themes");
})).catch(error => { console.error(error); process.exitCode = 1; });
