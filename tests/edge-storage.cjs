// Отдельный тест с Playwright и Edge. Запускается командой node tests/edge-storage.cjs.
const assert = require("node:assert/strict");
const SK = require("../core.js");
const SKProfiles = require("../profiles.js");
const analytics = require("../analytics.js");
const { withBrowser, withProfile } = require("./edge.cjs");

const today = SK.dateKey();
const oldest = SK.offset(today, -90);
const yesterday = SK.offset(today, -1);

withProfile(async profile => {
  await withBrowser(profile, async (page, send) => {
    const state = await send("saveProfile", {
      name: "Storage test", activate: true, settings: { ...SKProfiles.base, timerSeconds: 23 }
    });
    assert.equal(state.retentionDays, null);
    for (const date of [oldest, yesterday, today]) SK.bucket(state, date, "observe").ms = 1234;
    await page.evaluate(journal => chrome.storage.local.set({ journal }), state);
  });
  await withBrowser(profile, async (page, send) => {
    const state = await send("read");
    assert.equal(state.config.timerSeconds, 23);
    assert.equal(state.days[oldest].observe.ms, 1234);
    const cleared = await send("clearHistory", { range: { from: yesterday, to: yesterday } });
    assert.deepEqual(Object.keys(cleared.days).sort(), [oldest, today]);
    const limited = await send("setRetention", { days: 60 });
    assert.deepEqual(Object.keys(limited.days), [today]);
  });
  await withBrowser(profile, async (page, send) => {
    const state = await send("read");
    assert.equal(state.retentionDays, 60);
    assert.deepEqual(Object.keys(state.days), [today]);
    assert.equal(state.days[today].observe.ms, 1234);
    assert.equal(state.config.timerSeconds, 23);
    await page.getByText("Период выгрузки CSV", { exact: true }).click();
    await page.fill("#export-from", today);
    await page.fill("#export-to", today);
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("#export")]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    assert.equal(download.suggestedFilename(), `shorts-killer-${today}_${today}.csv`);
    const csv = Buffer.concat(chunks).toString("utf8");
    assert.equal(csv, analytics.csv(analytics.report(state, { from: today, to: today })));
    assert.ok(csv.includes(`${today},1234,`));
    await page.fill("#export-from", yesterday);
    await page.fill("#export-to", yesterday);
    await page.click("#export");
    await page.getByText("За выбранный период нет записей о Shorts.", { exact: true }).waitFor();
  });
  console.log("OK: settings, 90-day history, deletion, retention, CSV date filter and empty export");
}).catch(error => { console.error(error); process.exitCode = 1; });
