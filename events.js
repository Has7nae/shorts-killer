/* Условия и ключи событий общие для вкладок и фонового таймера. */
const SKEvents = ((core, analytics) => {
  const minute = 60000;
  const labels = {
    daily: "Приближение дневного лимита", rest: "Приближение перерыва",
    schedule: "Приближение запрета по расписанию", restored: "Окончание перерыва",
    goal: "Достижение цели сокращения", weekly: "Недельная сводка"
  };
  const channels = ["off", "site", "system"];
  const dateAt = time => core.dateKey(new Date(time));
  const settings = (raw = {}) => Object.fromEntries(Object.keys(labels).map(key =>
    [key, channels.includes(raw?.[key]) ? raw[key] : "off"]));

  function period(kind, now) {
    const to = dateAt(now);
    if (kind === "day") return { from: to, to };
    const weekday = (new Date(now).getDay() + 6) % 7;
    if (kind === "week") return { from: core.offset(to, -weekday), to };
    if (kind === "month") return { from: to.slice(0, 7) + "-01", to };
    if (kind === "completed") return { from: core.offset(to, -weekday - 7), to: core.offset(to, -weekday - 1) };
    throw new Error("Выбери день, неделю или месяц.");
  }

  function reportText(state, range) {
    const { days, totals } = analytics.report(state, range);
    const title = range.from === range.to ? range.to : range.from + " — " + range.to;
    if (!days.length) return "Shorts Killer · " + title + "\nНет записей за период.";
    return ["Shorts Killer · " + title, "Время просмотра — " + core.duration(totals.ms),
      "Открытия — " + totals.attempts, "Просмотры — " + totals.views, "Блокировки — " + totals.blocks,
      "Выходы — " + totals.exits, "Прежние разрешения — " + totals.priorGrants].join("\n");
  }

  function candidates(state, now, preferences) {
    const config = state.config;
    const day = dateAt(now);
    const events = [];
    const add = (kind, key, message) => {
      if (preferences[kind] !== "off") events.push({ kind, key: String(key), message });
    };
    if (preferences.weekly !== "off") {
      const range = period("completed", now);
      add("weekly", range.to, reportText(state, range));
    }
    if (config.mode !== "soft") return events;
    const window = core.scheduleWindow(config, now);
    const session = state.session;
    const until = state.lastBreakUntil || session?.until;
    if (until && now >= until && now - until < 5 * minute) {
      add("restored", until, "Обязательный перерыв закончился. Проверь доступ к Shorts.");
    }
    if (!window.blocked && window.next && window.next - now <= 5 * minute) {
      add("schedule", window.next, "До запрета по расписанию осталось не больше 5 минут.");
    }
    const { ms, views } = core.remaining(state, day);
    const nearTime = ms > 0 && ms <= minute;
    const nearCount = views === 1;
    if (!window.blocked && ms !== 0 && views !== 0 && !(session?.until > now) && (nearTime || nearCount)) {
      add("daily", day, "До дневного лимита " + [nearTime ? "не больше минуты" : "",
        nearCount ? "один ролик" : ""].filter(Boolean).join(" или ") + ".");
    }
    if (!window.blocked && session?.startAt != null && !session.finish && !(session.until > now) &&
        config.breakMinutes && now - session.lastAt < config.breakMinutes * minute) {
      const remainingMs = config.breakAfterMinutes * minute - session.ms;
      const remainingViews = config.breakAfterCount - session.views;
      if (config.breakAfterMinutes && remainingMs > 0 && remainingMs <= minute ||
          config.breakAfterCount && remainingViews === 1) {
        add("rest", session.startAt, "Приближается обязательный перерыв.");
      }
    }
    if (preferences.goal !== "off") {
      for (const [type, goal] of Object.entries(config.goals ?? {})) {
        if (goal.enabled && day >= core.offset(goal.startDate, goal.days)) {
          add("goal", [state.activeProfileId, type, goal.startDate, goal.days, goal.target].join(":"),
            "Достигнут целевой дневной лимит · " + goal.target + (type === "minutes" ? " мин." : " рол."));
        }
      }
    }
    return events;
  }

  function telegram(raw = {}) {
    const botToken = typeof raw?.botToken === "string" ? raw.botToken.trim() : "";
    const chatId = typeof raw?.chatId === "string" ? raw.chatId.trim() : "";
    const valid = /^\d+:[\w-]+$/.test(botToken) && /^-?\d+$|^@[\w]+$/.test(chatId);
    const enabled = valid && (raw.enabled ?? true) === true;
    return { botToken, chatId, enabled, weekly: enabled && raw.weekly === true };
  }

  async function sendTelegram(credentials, text, fetcher = fetch) {
    try {
      const response = await fetcher("https://api.telegram.org/bot" + credentials.botToken + "/sendMessage", {
        method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: credentials.chatId, text }), signal: AbortSignal.timeout(10000)
      });
      if (response.ok && (await response.json()).ok === true) return;
    } catch { /* Сведения о запросе могут содержать токен. */ }
    throw new Error("Не удалось отправить отчёт. Проверь подключение и реквизиты Telegram.");
  }

  return { labels, settings, period, reportText, candidates, telegram, sendTelegram };
})(typeof module !== "undefined" ? require("./core.js") : SK,
   typeof module !== "undefined" ? require("./analytics.js") : SKAnalytics);
if (typeof module !== "undefined") module.exports = SKEvents;
