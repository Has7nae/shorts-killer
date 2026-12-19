const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const extension = path.resolve(__dirname, "..");
async function withBrowser(profile, verify, seed, extensionPath = extension) {
  const context = await chromium.launchPersistentContext(profile, {
    channel: "msedge", headless: true,
    args: ["--disable-extensions-except=" + extensionPath, "--load-extension=" + extensionPath,
      "--no-first-run", "--disable-background-networking", "--disable-sync"]
  });
  try {
    const isExtension = worker => /^chrome-extension:\/\/[a-p]{32}\/worker\.js$/.test(worker.url());
    const worker = context.serviceWorkers().find(isExtension) ||
      await context.waitForEvent("serviceworker", { predicate: isExtension, timeout: 10000 });
    if (seed) await worker.evaluate(data => chrome.storage.local.set(data), seed);
    const page = await context.newPage();
    await page.goto(new URL("popup.html", worker.url()).href);
    await page.waitForFunction(() => document.getElementById("duration").textContent !== "—", null, { timeout: 10000 });
    const send = async (type, payload = {}) => {
      const reply = await page.evaluate(msg => chrome.runtime.sendMessage(msg), { type, ...payload });
      assert.ok(reply.ok, reply.error);
      return reply.state;
    };
    console.log("Edge", context.browser().version());
    await verify(page, send);
  } finally {
    await context.close();
  }
}

async function withProfile(test) {
  const temp = fs.realpathSync(os.tmpdir());
  const profile = fs.mkdtempSync(path.join(temp, "shorts-killer-edge-"));
  try {
    await test(profile);
  } finally {
    // Удаляем исключительно созданный этим тестом временный профиль.
    if (path.dirname(profile) === temp && path.basename(profile).startsWith("shorts-killer-edge-")) {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

module.exports = { withBrowser, withProfile };
