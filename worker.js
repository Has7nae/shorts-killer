"use strict";
importScripts("rules.js");
importScripts("core.js");
importScripts("profiles.js");
importScripts("analytics.js");
importScripts("limits.js");
importScripts("events.js");
importScripts("delivery.js");
importScripts("backup.js");

const db = chrome.storage.local;
const youtube = ["*://www.youtube.com/*", "*://youtube.com/*"];
const trusted = db.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
let queue = Promise.resolve();
let lastSweep;
const notifier = chrome.alarms ? SKDelivery.create(chrome, db, youtube) : null;
const noticeAlarm = "shorts-killer-notices";
if (notifier) {
  chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === noticeAlarm) notifier.kick(); });
  chrome.alarms.get(noticeAlarm).then(alarm => {
    if (!alarm) return chrome.alarms.create(noticeAlarm, { periodInMinutes: 1 });
  }).catch(() => console.warn("[Shorts Killer] Не удалось запустить таймер уведомлений."));
}

// До 0.9.0 каждое событие хранилось отдельным ключом. Удаляем такие копии
// только при очистке соответствующих дат или по выбранному сроку хранения.
async function removeOldEvents(matches) {
  const keys = Object.entries(await db.get(null))
    .filter(([key, event]) => key.startsWith("shortsKillerEvent:") && matches(event?.date))
    .map(([key]) => key);
  if (keys.length) await db.remove(keys);
}

async function readState(day, now) {
  await trusted;
  const { journal } = await db.get("journal");
  if (journal?.schemaVersion === 1) {
    // Обычное чтение может стать первым обращением после полуночи.
    const profilesAdded = SKProfiles.init(journal, true);
    const playbackAdded = SK.upgradePlayback(journal);
    const configAdded = journal.config.scheduleEnabled === undefined;
    if (configAdded) {
      const profile = SKProfiles.find(journal, journal.activeProfileId);
      journal.config = SK.settings({ ...profile?.settings, ...journal.config });
    }
    const maintained = SK.maintain(journal, day, now);
    if (profilesAdded || playbackAdded || configAdded || maintained) await db.set({ journal });
    if (journal.retentionDays !== null && lastSweep !== day) {
      await removeOldEvents(SK.expiredFilter(journal.retentionDays, day));
      lastSweep = day;
    }
    return journal;
  }
  if (journal?.schemaVersion !== undefined) {
    throw new Error("Неизвестная версия журнала. Обнови расширение");
  }
  if (journal) {
    const state = SK.migrate({ journal }, day);
    SKProfiles.init(state, true);
    SK.upgradePlayback(state);
    await db.set({ journal: state });
    return state;
  }
  const old = await db.get(null);
  const state = SK.migrate(old, day);
  SKProfiles.init(state, !!old.settings || Object.keys(state.legacy).length > 0);
  SK.upgradePlayback(state);
  const { botToken = "", chatId = "", ...legacySettings } = old.settings || {};
  const update = { journal: state, telegram: old.telegram || { botToken, chatId } };
  if (old.settings) update.settings = legacySettings;
  await db.set(update);
  return state;
}
function tabConfig(state) {
  return { ...state.config, profileId: state.activeProfileId, dataRevision: state.dataRevision };
}
async function notifyTabs(message, exceptTab) {
  const tabs = await chrome.tabs.query({ url: youtube });
  await Promise.allSettled(tabs.filter(tab => tab.id !== exceptTab).map(tab =>
    chrome.tabs.sendMessage(tab.id, message)));
}
async function handle(msg, sender) {
  const now = Date.now();
  const day = SK.dateKey(new Date(now));
  const popupUrl = chrome.runtime.getURL("popup.html");
  const ui = sender.url === popupUrl || sender.url === popupUrl + "?panel=1";
  if (msg.type === "noticeCheck") return {};
  const state = await readState(day, now);
  if (["setRetention", "clearHistory", "inspectBackup", "restoreBackup", "resetSettings"].includes(msg.type)) {
    if (!ui) throw new Error("Только из окна расширения");
    SK.assertEditable(state, now);
  }
  if (["enter", "allow", "continue", "recheck", "time", "exit", "boundary"].includes(msg.type) &&
      msg.dataRevision !== state.dataRevision) {
    return { action: "retry", config: tabConfig(state) };
  }
  let result;
  let accessChanged = false;
  switch (msg.type) {
    case "read":
      if (!ui) throw new Error("Только из окна расширения");
      return { state, ...await db.get(["telegram", "notificationSettings", "delivery"]) };
    case "dataInfo":
      if (!ui) throw new Error("Только из окна расширения");
      return { bytes: await db.getBytesInUse(null), quota: db.QUOTA_BYTES };
    case "createBackup":
      if (!ui) throw new Error("Только из окна расширения");
      return { text: await SKBackup.encode(state, (await db.get("notificationSettings")).notificationSettings) };
    case "inspectBackup": {
      const { journal } = await SKBackup.decode(msg.text, day);
      return { profiles: journal.profiles.length, days: SKAnalytics.report(journal).days.length };
    }
    case "restoreBackup":
    case "resetSettings": {
      if (msg.confirmed !== true) throw new Error("Подтверди замену данных или сброс настроек.");
      const restoring = msg.type === "restoreBackup";
      const update = restoring ? await SKBackup.decode(msg.text, day) :
        { journal: SK.migrate({}, day), notificationSettings: SKEvents.settings() };
      const journal = update.journal;
      if (!restoring) {
        SKProfiles.init(journal, false);
        for (const key of ["days", "legacy", "profileDays", "analyticsDays", "analyticsOpenings", "dataRevision"]) {
          if (state[key] !== undefined) journal[key] = state[key];
        }
      } else journal.dataRevision = crypto.randomUUID();
      const local = restoring ? SKEvents.telegram((await db.get("telegram")).telegram) : { botToken: "", chatId: "" };
      update.telegram = { botToken: local.botToken, chatId: local.chatId, enabled: false, weekly: false };
      update.settings = {};
      SK.maintain(journal, day, now);
      try { await db.set(update); }
      catch { throw new Error("Не удалось записать данные. Проверь доступное место и повтори попытку."); }
      if (restoring) await removeOldEvents(() => true)
        .catch(() => console.warn("[Shorts Killer] Не удалось удалить прежние служебные записи."));
      lastSweep = undefined;
      await notifyTabs({ type: "config", config: tabConfig(journal) })
        .catch(() => console.warn("[Shorts Killer] Не удалось обновить настройки во вкладках."));
      return { state: journal };
    }
    case "sendReport": {
      if (!ui) throw new Error("Только из окна расширения");
      const credentials = SKEvents.telegram((await db.get("telegram")).telegram);
      if (!credentials.enabled) throw new Error("Включи Telegram и сохрани реквизиты.");
      return { report: { credentials, text: SKEvents.reportText(state, SKEvents.period(msg.period, now)) } };
    }
    case "selectProfile":
    case "saveProfile":
    case "deleteProfile": {
      if (!ui) throw new Error("Только из окна расширения");
      const before = JSON.stringify(tabConfig(state));
      SKProfiles.change(state, msg, day, SK, now);
      if (before !== JSON.stringify(tabConfig(state))) SKAnalytics.trackLimits(state, day);
      await db.set({ journal: state });
      if (before !== JSON.stringify(tabConfig(state))) await notifyTabs({ type: "config", config: tabConfig(state) });
      return { state };
    }
    case "setRetention":
    case "clearHistory": {
      const setting = msg.type === "setRetention";
      const matches = setting ? SK.expiredFilter(msg.days, day) : SK.historyFilter(msg.range);
      if (setting) state.retentionDays = msg.days;
      if (matches) SK.removeHistory(state, matches);
      await db.set({ journal: state });
      if (matches) await removeOldEvents(matches);
      if (setting) lastSweep = day;
      if (matches) await notifyTabs({ type: "accessChanged" });
      return { state };
    }
    case "save": {
      if (!ui) throw new Error("Только из окна расширения");
      const old = JSON.stringify(tabConfig(state));
      // Тема общая. Ограничения меняются только через редактор профилей.
      SK.configure(state, { theme: msg.patch?.theme ?? state.config.theme }, day, now);
      const update = { journal: state };
      if (msg.notificationSettings) update.notificationSettings = SKEvents.settings(msg.notificationSettings);
      if (msg.telegram) {
        const next = SKEvents.telegram(msg.telegram);
        if (msg.telegram.enabled && !next.enabled) throw new Error("Проверь токен бота и Chat ID.");
        if (next.weekly) {
          const previous = (await db.get("telegram")).telegram;
          const unchanged = previous?.weekly && previous.botToken === next.botToken && previous.chatId === next.chatId;
          next.weeklySince = unchanged && previous.weeklySince ? previous.weeklySince : day;
        }
        update.telegram = next;
      }
      await db.set(update);
      if (old !== JSON.stringify(tabConfig(state))) await notifyTabs({ type: "config", config: tabConfig(state) });
      return { state };
    }
    case "init":
      return { config: tabConfig(state) };
    case "enter":
    case "allow":
    case "recheck":
    case "continue": {
      if (msg.type === "allow" && (msg.mode !== state.config.mode ||
          msg.profileId !== state.activeProfileId)) return { action: "retry" };
      const tracking = SKAnalytics.trackOpening(state, sender.tab?.id, msg.viewKey ?? msg.opening);
      result = { ...SKLimits.decision(state, msg, now, tracking), config: tabConfig(state) };
      break;
    }
    case "boundary":
      accessChanged = SKLimits.boundary(state, now, msg.opening);
      break;
    case "exit":
      SK.bucket(state, day, "soft").exits++;
      // Добровольный выход завершает вопрос без ответа.
      if (state.analyticsOpenings?.[sender.tab?.id]?.key === msg.viewKey && msg.viewKey) {
        delete state.analyticsOpenings[sender.tab.id];
      }
      break;
    case "time": {
      if (!Number.isSafeInteger(msg.end) || Math.abs(now - msg.end) > 60000) return {};
      if (msg.profileId != null && (typeof msg.profileId !== "string" ||
          !/^[\w.-]{1,80}$/.test(msg.profileId))) return {};
      if (!SK.validInterval(msg.start, msg.end)) return {};
      const tracking = SKAnalytics.trackOpening(state, sender.tab?.id, msg.viewKey ?? msg.opening);
      result = SKLimits.playback(state, msg, now, tracking);
      if (result?.action === "block") SKAnalytics.trackAccess(state, day, msg, "block", tracking);
      accessChanged = result?.action === "block" || result?.finish;
      // Запоздалый интервал из вчерашней вкладки не должен вернуть истёкшую дату.
      SK.maintain(state, day, now);
      break;
    }
    default:
      throw new Error("Неизвестный запрос");
  }
  const summary = { ms: SK.total(state.days[day], "ms"), views: SK.total(state.days[day], "views") };
  if (result?.action === "block") {
    Object.assign(result, summary, { remaining: SK.remaining(state, day) });
  }
  await db.set({ journal: state });
  if (accessChanged) notifyTabs({ type: "accessChanged" }, sender.tab?.id)
    .catch(error => console.warn("[Shorts Killer]", error.message));
  return result || {};
}
// One queue serializes read/check/write, including two tabs racing for the last slot.
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  const task = queue.then(() => handle(msg, sender));
  queue = task.catch(() => {});
  task.then(async data => {
    if (msg.type === "sendReport") {
      await SKEvents.sendTelegram(data.report.credentials, data.report.text);
      return {};
    }
    if (msg.type !== "read") notifier?.kick(sender.tab?.id);
    return data;
  }).then(data => respond({ ok: true, ...data }),
    e => respond({ ok: false, error: e.message }));
  return true;
});

function forgetOpenings(tab) {
  queue = queue.then(async () => {
    const { journal } = await db.get("journal");
    if (journal?.schemaVersion !== 1 || !journal.analyticsOpenings) return;
    if (tab === undefined) delete journal.analyticsOpenings;
    else {
      if (!Object.hasOwn(journal.analyticsOpenings, tab)) return;
      delete journal.analyticsOpenings[tab];
    }
    await db.set({ journal });
  }).catch(error => console.warn("[Shorts Killer]", error.message));
}
chrome.tabs.onRemoved?.addListener(tab => forgetOpenings(tab));
chrome.runtime.onStartup?.addListener(() => forgetOpenings());
