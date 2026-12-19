/* Уведомления и сетевые запросы выполняются вне очереди учёта просмотра. */
const SKDelivery = ((events, core) => {
  function create(chrome, db, youtube, opts = {}) {
    const now = opts.now ?? Date.now;
    const send = opts.send ?? events.sendTelegram;
    let running = false;
    let pending = false;
    let preferredTab;
    let timer;

    async function show(event, channel, theme) {
      if (channel === "system") {
        if (!await chrome.permissions.contains({ permissions: ["notifications"] }) ||
            await chrome.notifications?.getPermissionLevel() !== "granted") return false;
        await chrome.notifications.create("shorts-" + event.kind + "-" + event.key, {
          type: "basic", title: events.labels[event.kind], message: event.message,
          iconUrl: chrome.runtime.getURL("notice-icon.png")
        });
        return true;
      }
      const tabs = await chrome.tabs.query({ url: youtube });
      tabs.sort((a, b) => Number(b.id === preferredTab) - Number(a.id === preferredTab) ||
        Number(b.active) - Number(a.active));
      for (const tab of tabs) {
        try {
          if (await chrome.tabs.sendMessage(tab.id, { type: "showNotice", ...event, theme })) return true;
        } catch { /* Вкладка могла закрыться или ещё загружается. */ }
      }
      return false;
    }

    async function dispatch() {
      const snapshot = await db.get(["notificationSettings", "telegram", "delivery"]);
      const preferences = events.settings(snapshot.notificationSettings);
      const credentials = events.telegram(snapshot.telegram);
      if (!credentials.weekly && Object.values(preferences).every(value => value === "off")) return;
      const { journal } = await db.get("journal");
      if (journal?.schemaVersion !== 1) return;
      const time = now();
      core.maintain(journal, core.dateKey(new Date(time)), time);
      const delivery = snapshot.delivery ?? {};
      const shown = delivery.shown ??= {};
      for (const event of events.candidates(journal, time, preferences)) {
        const key = event.kind === "goal" ? "goal:" + event.key : event.kind;
        if (shown[key] === event.key) continue;
        try {
          if (await show(event, preferences[event.kind], journal.config.theme)) {
            shown[key] = event.key;
            await db.set({ delivery });
          }
        } catch { /* Настройки ограничения не зависят от показа уведомления. */ }
      }
      const week = events.period("completed", time);
      if (!credentials.weekly || !snapshot.telegram.weeklySince || week.to < snapshot.telegram.weeklySince ||
          delivery.telegramWeek >= week.to) return;
      // Telegram не принимает ключ идемпотентности. Один сетевой запрос на неделю,
      // даже если ответ потерялся после фактической доставки.
      delivery.telegramWeek = week.to;
      await db.set({ delivery });
      const latest = (await db.get("telegram")).telegram;
      if (JSON.stringify(latest) !== JSON.stringify(snapshot.telegram)) return;
      try {
        await send(credentials, events.reportText(journal, week));
        delivery.telegramStatus = "sent";
      } catch {
        delivery.telegramStatus = "failed";
      }
      await db.set({ delivery });
    }

    async function flush() {
      if (running) { pending = true; return; }
      running = true;
      try {
        do {
          pending = false;
          await dispatch();
        } while (pending);
      } finally { running = false; }
    }

    function kick(tab) {
      if (tab !== undefined) preferredTab = tab;
      timer ??= setTimeout(() => {
        timer = undefined;
        flush().catch(() => console.warn("[Shorts Killer] Не удалось обработать уведомления."));
      }, 750);
    }

    return { kick, flush };
  }
  return { create };
})(typeof module !== "undefined" ? require("./events.js") : SKEvents,
   typeof module !== "undefined" ? require("./core.js") : SK);
if (typeof module !== "undefined") module.exports = SKDelivery;
