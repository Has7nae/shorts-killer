"use strict";
importScripts("core.js");

const db = chrome.storage.local;
const youtube = ["*://www.youtube.com/*", "*://youtube.com/*"];
const trusted = db.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
let queue = Promise.resolve();

async function readState(day) {
  await trusted;
  const { journal } = await db.get("journal");
  if (journal) {
    SK.maintain(journal, day);
    return journal;
  }
  const old = await db.get(null);
  const state = SK.migrate(old, day);
  // Keep old events for rollback, but leave no second copy of the credentials.
  const { botToken = "", chatId = "", ...legacySettings } = old.settings || {};
  await db.set({ journal: state, telegram: { botToken, chatId }, settings: legacySettings });
  return state;
}
async function notifyTabs(config) {
  const tabs = await chrome.tabs.query({ url: youtube });
  await Promise.allSettled(tabs.map(tab =>
    chrome.tabs.sendMessage(tab.id, { type: "config", config })));
}
async function handle(msg, sender) {
  const day = SK.dateKey();
  const ui = sender.url === chrome.runtime.getURL("popup.html");
  const state = await readState(day);
  let result;
  switch (msg.type) {
    case "read":
      if (!ui) throw new Error("Только из окна расширения");
      return { state, telegram: (await db.get("telegram")).telegram };
    case "save": {
      if (!ui) throw new Error("Только из окна расширения");
      const old = JSON.stringify(state.config);
      SK.configure(state, msg.patch, day);
      const update = { journal: state };
      if (msg.telegram) update.telegram = msg.telegram;
      await db.set(update);
      if (old !== JSON.stringify(state.config)) await notifyTabs(state.config);
      return { state };
    }
    case "init":
      return { config: state.config };
    case "enter":
    case "allow":
    case "recheck":
      if (msg.type === "allow" && msg.mode !== state.config.mode) return { action: "retry" };
      result = { action: SK.decide(state, day, msg.type), config: state.config,
        used: SK.used(state, day) };
      break;
    case "exit":
      SK.bucket(state, day, "soft").exits++;
      break;
    case "time":
      if (Math.abs(Date.now() - msg.end) > 60000) return {};
      SK.record(state, msg.mode, msg.start, msg.end);
      break;
    default:
      throw new Error("Неизвестный запрос");
  }
  await db.set({ journal: state });
  return result || {};
}
// One queue serializes read/check/write, including two tabs racing for the last slot.
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  const task = queue.then(() => handle(msg, sender));
  queue = task.catch(() => {});
  task.then(data => respond({ ok: true, ...data }),
    e => respond({ ok: false, error: e.message }));
  return true;
});
