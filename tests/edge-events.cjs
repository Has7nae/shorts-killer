const assert = require("node:assert/strict");
const { withBrowser, withProfile } = require("./edge.cjs");

const host = "https://www.youtube.com";
withProfile(profile => withBrowser(profile, async (popup, send) => {
  await send("selectProfile", { id: "observe" });
  await popup.reload();
  await popup.click("#options");
  await popup.getByText("Уведомления", { exact: true }).click();
  assert.equal(await popup.getByLabel("Окончание перерыва").inputValue(), "off");
  await popup.getByLabel("Недельная сводка").selectOption("site");
  await popup.getByLabel("Приближение дневного лимита").selectOption("system");
  await popup.getByText("Системные уведомления требуют разрешения браузера.").waitFor();
  await popup.getByText("Отчёт в Telegram", { exact: true }).click();
  assert.equal(await popup.locator("#telegram-enabled").isChecked(), false);
  assert.equal(await popup.locator("#report").isDisabled(), true);
  await popup.check("#telegram-enabled");
  await popup.fill("#token", "123:test_token");
  await popup.fill("#chat", "456");
  await popup.locator("#settings .sk-primary").click();
  await popup.click("#options");
  if (!await popup.getByLabel("Недельная сводка").isVisible()) await popup.getByText("Уведомления", { exact: true }).click();
  assert.equal(await popup.getByLabel("Недельная сводка").inputValue(), "site");

  const context = popup.context();
  const worker = context.serviceWorkers().find(entry => entry.url().endsWith("/worker.js"));
  await worker.evaluate(() => {
    globalThis.telegramRequests = [];
    globalThis.fetch = async (url, options) => {
      globalThis.telegramRequests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ ok: true }) };
    };
  });
  await context.route(host + "/**", route => route.fulfill({ contentType: "text/html", body: "<title>Test</title>" }));
  const site = await context.newPage();
  await site.goto(host + "/shorts/notifications");
  await site.locator(".sk-site-notice .sk-card").waitFor();
  assert.match(await site.locator(".sk-site-notice").textContent(), /Shorts Killer/);
  const second = await context.newPage();
  await second.goto(host + "/shorts/notifications-second");
  await second.waitForFunction(async () => document.readyState === "complete");
  await second.reload();
  assert.equal(await worker.evaluate(() => globalThis.telegramRequests.length), 0);
  await popup.bringToFront();
  if (!await popup.locator("#report").isVisible()) await popup.getByText("Отчёт в Telegram", { exact: true }).click();
  for (const period of ["day", "week", "month"]) {
    await popup.selectOption("#report-period", period);
    await popup.click("#report");
    await popup.getByText("Отчёт отправлен", { exact: true }).waitFor();
  }
  const calls = await worker.evaluate(() => globalThis.telegramRequests);
  assert.equal(calls.length, 3);
  assert.equal(await second.locator(".sk-site-notice").count(), 0);
  assert.ok(calls.every(call => call.body.chat_id === "456" && !call.body.text.includes("test_token")));
  await popup.click("#delete-telegram");
  await popup.getByText("Реквизиты удалены.").waitFor();
  assert.equal(await popup.locator("#token").inputValue(), "");
  assert.ok(await popup.locator("#report").isDisabled());
  console.log("OK: saved channels, site notice once across tabs, independent Telegram, mocked periods and credential removal");
})).catch(error => { console.error(error); process.exitCode = 1; });
