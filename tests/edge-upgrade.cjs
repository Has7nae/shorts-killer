const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const SK = require("../core.js");
const { withBrowser, withProfile } = require("./edge.cjs");

const root = path.resolve(__dirname, "..");
const legacyCommit = "38d10de";
const day = SK.dateKey();
const telegram = { botToken: "123:upgrade_fixture", chatId: "456" };

function installLegacy(destination) {
  const files = ["manifest.json", "core.js", "worker.js", "content.js",
    "popup.html", "popup.js", "popup.css", "overlay.css"];
  fs.mkdirSync(destination);
  for (const file of files) {
    fs.writeFileSync(path.join(destination, file), execFileSync("git", ["show", legacyCommit + ":" + file], { cwd: root }));
  }
}

function installCurrent(destination) {
  for (const file of fs.readdirSync(root, { withFileTypes: true })) {
    if (file.isFile() && /\.(?:js|css|html|png|json)$/.test(file.name)) {
      fs.copyFileSync(path.join(root, file.name), path.join(destination, file.name));
    }
  }
}

withProfile(async tmp => {
  const source = path.join(tmp, "source");
  const extension = path.join(tmp, "extension");
  installLegacy(extension);
  let url, copy, csv;
  const old = {
    settings: { ...telegram, mode: "soft", dailyLimit: 5, timerSeconds: 10 },
    "shortsKillerEvent:one": { type: "watched", date: day },
    "shortsKillerEvent:two": { type: "watched", date: day }
  };
  await withBrowser(source, async (popup, send) => {
    url = popup.url();
    const state = await send("read");
    assert.equal(state.legacy[day].grants, 2);
    installCurrent(extension);
    // При копировании файлов новое окно уже доступно, а фоновый процесс ещё работает на 0.9.0.
    const mixed = await popup.context().newPage();
    await mixed.goto(url);
    await mixed.waitForFunction(() => document.getElementById("status").textContent);
    assert.match(await mixed.getByRole("status").textContent(), /Перезагрузи Shorts Killer/);
    const saved = await send("read");
    assert.deepEqual(saved.config, state.config);
    assert.deepEqual(saved.legacy, state.legacy);
    await mixed.close();
    const updated = popup.context().waitForEvent("serviceworker", {
      predicate: worker => worker.url().endsWith("/worker.js"), timeout: 10000
    });
    await popup.evaluate(() => setTimeout(() => chrome.runtime.reload(), 100));
    const worker = await updated;
    assert.equal(await worker.evaluate(() => chrome.runtime.getManifest().version), "1.0.0");
  }, old, extension);

  await withBrowser(source, async (popup, send) => {
    assert.equal(popup.url(), url, "Extension ID is unchanged across the update");
    const state = await send("read");
    assert.equal(state.activeProfileId, "legacy-0.9");
    assert.equal(SK.remaining(state, day).views, 3);
    assert.equal(SK.priorGrants(state, day), 2);
    assert.equal(SK.total(state.days[day], "views"), 0);
    const { telegram: credentials } = await popup.evaluate(() => chrome.runtime.sendMessage({ type: "read" }));
    assert.deepEqual(credentials, telegram);
    copy = await popup.evaluate(async () => (await chrome.runtime.sendMessage({ type: "createBackup" })).text);
    assert.doesNotMatch(copy, /upgrade_fixture|botToken|chatId/);
    csv = await exportCsv(popup);
  }, undefined, extension);

  const target = path.join(tmp, "target");
  async function check(popup, send) {
    const state = await send("read");
    assert.equal(SK.remaining(state, day).views, 3);
    assert.equal(SK.priorGrants(state, day), 2);
    assert.equal(await exportCsv(popup), csv);
    const { telegram: credentials } = await popup.evaluate(() => chrome.runtime.sendMessage({ type: "read" }));
    assert.deepEqual(credentials, { enabled: false, weekly: false, botToken: "", chatId: "" });
    const [panel] = await Promise.all([popup.context().waitForEvent("page"), popup.click("#open-panel")]);
    await panel.getByRole("button", { name: "Аналитика", exact: true }).click();
    const prior = panel.locator("#period-totals").getByText("Прежние разрешения", { exact: true });
    assert.equal(await prior.evaluate(term => term.nextElementSibling.textContent), "2");
    assert.equal(await panel.locator("#period-totals").getByText("Просмотры", { exact: true })
      .evaluate(term => term.nextElementSibling.textContent), "0");
    await panel.close();
  }
  await withBrowser(target, async (popup, send) => {
    assert.equal((await send("read")).activeProfileId, null);
    await send("restoreBackup", { text: copy, confirmed: true });
    await popup.reload();
    await check(popup, send);
  });
  await withBrowser(target, check);
  console.log("OK: actual 0.9.0 upgrade with stable ID, clean restore, separate prior grants, matching CSV after restart");
}).catch(error => { console.error(error); process.exitCode = 1; });

async function exportCsv(popup) {
  const [file] = await Promise.all([popup.waitForEvent("download"), popup.click("#export")]);
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
