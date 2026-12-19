const assert = require("node:assert/strict");
const SK = require("../core.js");
const SKProfiles = require("../profiles.js");
const { withBrowser, withProfile } = require("./edge.cjs");

const today = SK.dateKey();
const yesterday = SK.offset(today, -1);
const past = SK.offset(today, -3);

withProfile(profile => withBrowser(profile, async (popup, send) => {
  for (const [name, activate] of [["Учёба", true], ["Отдых", false]]) {
    await send("saveProfile", { name, activate, settings: SKProfiles.base });
  }
  const state = await send("read");
  for (const date of [today, yesterday, past]) SK.bucket(state, date, "observe").ms = 1234;
  await popup.evaluate(journal => chrome.storage.local.set({
    journal, telegram: { botToken: "123:local_test", chatId: "456", enabled: true, weekly: false }
  }), state);
  await popup.reload();
  const [panel] = await Promise.all([popup.context().waitForEvent("page"), popup.click("#open-panel")]);
  await panel.getByRole("button", { name: "Данные", exact: true }).click();
  await panel.getByText(/^Занято /).waitFor();
  await panel.setViewportSize({ width: 376, height: 680 });
  assert.ok(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const bytes = await panel.evaluate(() => chrome.storage.local.getBytesInUse(null));
  assert.match(await panel.locator("#data-usage").textContent(), new RegExp(String(bytes).split("").join("[\\s\\u00a0\\u202f]*")));

  async function download() {
    const [file] = await Promise.all([panel.waitForEvent("download"), panel.click("#backup-download")]);
    const chunks = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8");
  }
  const copy = await download();
  assert.equal(JSON.parse(copy).data.journal.profiles.length, 2);
  assert.doesNotMatch(copy, /local_test|botToken|chatId/);
  const upload = content => panel.locator("#backup-file").setInputFiles({
    name: "test.json", mimeType: "application/json", buffer: Buffer.from(content)
  });
  const confirmClick = selector => {
    panel.once("dialog", dialog => dialog.accept());
    return panel.click(selector);
  };
  await panel.fill("#clear-from", yesterday);
  await panel.fill("#clear-to", yesterday);
  await confirmClick('#history-form button[type="submit"]');
  await panel.getByText("История за период удалена.", { exact: true }).waitFor();
  assert.deepEqual(Object.keys((await send("read")).days).sort(), [past, today]);
  await panel.fill("#retention-days", "2");
  await confirmClick("#retention-form button");
  await panel.getByText("Срок хранения сохранён.", { exact: true }).waitFor();
  assert.deepEqual(Object.keys((await send("read")).days), [today]);

  await upload(copy);
  await panel.getByText(/Восстановление заменит настройки/).waitFor();
  assert.equal(await download(), await download());
  await panel.click("#backup-cancel");
  assert.deepEqual(Object.keys((await send("read")).days), [today]);
  await upload(copy.replace("1234", "4321"));
  await panel.getByText(/Контрольная сумма копии не совпадает/).waitFor();
  assert.deepEqual(Object.keys((await send("read")).days), [today]);
  await upload(copy);
  await panel.click("#backup-restore");
  await panel.getByText("Резервная копия восстановлена.", { exact: true }).waitFor();
  assert.deepEqual(Object.keys((await send("read")).days).sort(), [past, yesterday, today]);
  assert.equal((await send("read")).retentionDays, null);
  const telegram = await panel.evaluate(async () => (await chrome.storage.local.get("telegram")).telegram);
  assert.equal(telegram.botToken, "123:local_test");
  assert.equal(telegram.enabled, false);

  await confirmClick("#reset-settings");
  await panel.getByText("Настройки сброшены.", { exact: true }).waitFor();
  assert.equal((await send("read")).profiles.length, 0);
  assert.equal(Object.keys((await send("read")).days).length, 3);
  await confirmClick("#clear-all");
  await panel.getByText("История удалена.", { exact: true }).waitFor();
  assert.deepEqual((await send("read")).days, {});
  await send("saveProfile", { name: "Фиксация", activate: true, settings: { ...SKProfiles.base, lockHours: 1 } });
  await panel.reload();
  await panel.getByRole("button", { name: "Данные", exact: true }).click();
  assert.match(await panel.locator("#protection-info").textContent(), /Фиксация/);
  for (const id of ["backup-file", "retention-days", "clear-all", "reset-settings"]) {
    assert.ok(await panel.locator("#" + id).isDisabled());
  }
  assert.ok(JSON.parse(await download()).data.journal.fixedUntil);
  console.log("OK: storage usage, retention, protected backup, cancel, validation, replacement, reset and deletion");
})).catch(error => { console.error(error); process.exitCode = 1; });
