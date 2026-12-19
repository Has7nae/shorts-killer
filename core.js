/* Shared logic for the worker, popup, content script and Node tests. */
const SK = (() => {
  "use strict";
  const rules = typeof module !== "undefined" ? require("./rules.js") : SKRules;
  const labels = { observe: "Наблюдение", soft: "Мягкий", hard: "Жёсткий" };
  const choices = { bored: "Скучно", habit: "По привычке", rest: "Хочу отдохнуть" };
  const modes = Object.keys(labels);
  const pad = n => String(n).padStart(2, "0");
  function dateKey(d = new Date()) {
    return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-");
  }
  function offset(day, n) {
    const d = new Date(day + "T12:00:00");
    d.setDate(d.getDate() + n);
    return dateKey(d);
  }
  function midnightAfter(now) {
    const next = new Date(now);
    next.setHours(24, 0, 0, 0);
    return +next;
  }
  function shortId(path) {
    return /^\/shorts\/([\w-]+)\/?$/.exec(path)?.[1] || null;
  }
  const nonnegative = (n, fallback) => Number.isSafeInteger(n) && n >= 0 ? n : fallback;
  function settings(raw = {}) {
    const lockHours = nonnegative(raw.lockHours, 0);
    return {
      theme: ["light", "dark"].includes(raw.theme) ? raw.theme : "system",
      mode: modes.includes(raw.mode) ? raw.mode : "soft",
      timerSeconds: nonnegative(raw.timerSeconds, 10),
      dailyLimit: nonnegative(raw.dailyLimit, 5),
      dailyMinutes: nonnegative(raw.dailyMinutes, 0),
      breakAfterMinutes: nonnegative(raw.breakAfterMinutes, 0),
      breakAfterCount: nonnegative(raw.breakAfterCount, 0),
      breakMinutes: nonnegative(raw.breakMinutes, 0),
      question: ["off", "reflect", "choice", "text"].includes(raw.question) ? raw.question : "reflect",
      scheduleEnabled: raw.scheduleEnabled === true && !!raw.schedule?.length,
      scheduleMode: raw.scheduleMode === "allow" ? "allow" : "block",
      schedule: raw.schedule ?? [],
      goals: raw.goals ?? {},
      lockHours,
      strictLimit: !lockHours && !!raw.strictLimit,
      hideShortsEverywhere: !!raw.hideShortsEverywhere
    };
  }
  function bucket(state, day, mode) {
    const row = state.days[day] ??= {};
    return row[mode] ??= { attempts: 0, grants: 0, blocks: 0, exits: 0, ms: 0 };
  }
  const isDay = day => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)
    && dateKey(new Date(day + "T12:00:00")) === day;

  // В журнал попадают только известные счётчики. Старые разрешения не равны просмотрам.
  function copyCounters(target, source) {
    for (const key of Object.keys(target)) {
      if (Number.isSafeInteger(source[key]) && source[key] >= 0) target[key] = source[key];
    }
  }
  function migrate(data, today) {
    const journal = data.journal;
    const old = journal?.config || data.settings || {};
    const state = { schemaVersion: 1, retentionDays: null, config: settings(old),
      days: {}, legacy: {}, locked: null };
    if (journal) {
      // В 0.9.0 события уже были учтены в legacy. Повторно их не суммируем.
      for (const [day, row] of Object.entries(journal.days)) {
        if (!isDay(day)) continue;
        for (const mode of modes) {
          if (row[mode]) copyCounters(bucket(state, day, mode), row[mode]);
        }
      }
      for (const [day, row] of Object.entries(journal.legacy)) {
        if (!isDay(day)) continue;
        const counters = { attempts: 0, grants: 0 };
        copyCounters(counters, row);
        state.legacy[day] = counters;
      }
      if (journal.locked === today) state.locked = today;
      maintain(state, today);
      return state;
    }
    for (const [k, e] of Object.entries(data)) {
      if (!k.startsWith("shortsKillerEvent:") || !isDay(e?.date)) continue;
      if (e.type !== "trigger" && e.type !== "watched") continue;
      const row = state.legacy[e.date] ??= { attempts: 0, grants: 0 };
      if (e.type === "trigger") row.attempts++;
      else row.grants++;
    }
    if (old.strictLimit && old.strictLimitDate === today && old.strictLimitValue > 0) {
      state.config.dailyLimit = old.strictLimitValue;
      state.locked = today;
    }
    maintain(state, today);
    return state;
  }
  function used(state, day) {
    return total(state.days[day], "views") + priorGrants(state, day);
  }
  function priorGrants(state, day) {
    const soft = state.days[day]?.soft;
    return (soft?.priorGrants ?? (state.profileDays ? 0 : soft?.grants) ?? 0) +
      (state.legacy[day]?.grants || 0);
  }
  function upgradePlayback(state) {
    if (state.profileDays) return false;
    for (const row of Object.values(state.days)) {
      if (row.soft?.grants) row.soft.priorGrants = row.soft.grants;
    }
    state.profileDays = {};
    return true;
  }
  function exhausted(state, day) {
    const { ms, views } = remaining(state, day);
    return views === 0 || ms === 0;
  }
  // Обе границы периода включаются. Для полной очистки нужна явная команда.
  function historyFilter(range) {
    if (range?.all === true && range.from === undefined && range.to === undefined) {
      return () => true;
    }
    if (range?.all !== undefined || !isDay(range?.from) || !isDay(range?.to) || range.from > range.to) {
      throw new Error("Проверь даты начала и конца периода");
    }
    return day => day >= range.from && day <= range.to;
  }
  function expiredFilter(days, today) {
    if (days === null) return null;
    if (!Number.isSafeInteger(days) || days < 1) throw new Error("Укажи срок в целых днях");
    // Сегодня входит в срок. Локальные даты учитывают дни с переводом часов.
    const first = offset(today, 1 - days);
    if (!isDay(first)) throw new Error("Слишком большой срок хранения");
    return day => day < first;
  }
  function removeHistory(state, matches) {
    let changed = false;
    for (const rows of [state.days, state.legacy, state.profileDays ?? {}, state.analyticsDays ?? {}]) {
      for (const day of Object.keys(rows)) {
        if (matches(day)) {
          delete rows[day];
          changed = true;
        }
      }
    }
    for (const opening of Object.values(state.analyticsOpenings ?? {})) {
      if (opening.measured && matches(opening.viewDay)) {
        delete opening.measured;
        changed = true;
      }
      for (const day of Object.keys(opening.pending ?? {})) {
        if (matches(day)) {
          delete opening.pending[day];
          changed = true;
        }
      }
    }
    return changed;
  }
  function protection(state, now = Date.now()) {
    if (state.fixedUntil > now) return { reason: "fixed", until: state.fixedUntil };
    if (state.locked === dateKey(new Date(now))) return { reason: "strict", until: midnightAfter(now) };
    return null;
  }
  function protectionText(lock) {
    if (!lock) return "";
    if (lock.reason === "strict") return "Строгая защита действует до местной полуночи (00:00).";
    return "Фиксация настроек действует до " + new Date(lock.until).toLocaleString("ru-RU", {
      dateStyle: "short", timeStyle: "medium"
    }) + ".";
  }
  function assertEditable(state, now) {
    const lock = protection(state, now);
    if (lock) throw new Error(protectionText(lock));
  }
  function maintain(state, today, now = Date.now()) {
    const expired = expiredFilter(state.retentionDays, today);
    const removed = expired && removeHistory(state, expired);
    const { locked, fixedUntil, config: { mode } } = state;
    const oldFinish = state.lastDailyView && state.lastDailyView.day < offset(today, -1);
    if (oldFinish) delete state.lastDailyView;
    if (state.locked !== today) state.locked = null;
    if (fixedUntil !== undefined && fixedUntil <= now) delete state.fixedUntil;
    if (state.config.mode === "soft" && state.config.strictLimit && exhausted(state, today)) state.locked = today;
    if (state.locked && state.config.mode === "observe") state.config.mode = "soft";
    return !!(removed || oldFinish) || locked !== state.locked || fixedUntil !== state.fixedUntil ||
      mode !== state.config.mode;
  }
  function configure(state, patch, today, now = Date.now()) {
    maintain(state, today, now);
    const next = settings({ ...state.config, ...patch });
    if (JSON.stringify(next) !== JSON.stringify(settings({ ...state.config, theme: next.theme }))) {
      assertEditable(state, now);
    }
    state.config = next;
    maintain(state, today, now);
  }
  function decide(state, day, action, denied = exhausted(state, day), now = Date.now(), countBlock = true) {
    upgradePlayback(state);
    maintain(state, day, now);
    const mode = state.config.mode;
    const row = bucket(state, day, mode);
    if (action === "enter") row.attempts++;
    if (mode === "observe") return "play";
    if (mode === "hard" || denied) {
      if (countBlock) row.blocks++;
      return "block";
    }
    if (action === "allow") row.grants++;
    else if (action !== "continue" && (state.config.timerSeconds > 0 || state.config.question !== "off")) return "ask";
    return "play";
  }
  // При смене даты время делится, а просмотр относится к моменту пересечения порога.
  function validInterval(start, end) {
    return Number.isSafeInteger(start) && Number.isSafeInteger(end) && end > start && end - start <= 10000;
  }
  function record(state, mode, start, end, profileId, viewedAt, limit = state.config.dailyLimit, countBlock = true) {
    if (!modes.includes(mode) || !validInterval(start, end)) return;
    function profileBucket(day) {
      if (!state.profileDays || profileId === undefined) return null;
      const profiles = state.profileDays[day] ??= {};
      return profiles["profile:" + profileId] ??= { ms: 0, views: 0 };
    }
    function addTime(day, ms) {
      bucket(state, day, mode).ms += ms;
      const profile = profileBucket(day);
      if (profile) profile.ms += ms;
    }
    const midnight = new Date(end);
    midnight.setHours(0, 0, 0, 0);
    if (start < +midnight) addTime(dateKey(new Date(start)), +midnight - start);
    if (end > Math.max(start, +midnight))
      addTime(dateKey(new Date(end)), end - Math.max(start, +midnight));
    if (!Number.isSafeInteger(viewedAt) || viewedAt <= start || viewedAt > end) return;
    const day = dateKey(new Date(viewedAt));
    const row = bucket(state, day, mode);
    if (mode === "soft" && limit > 0 && used(state, day) >= limit) {
      if (countBlock) row.blocks++;
      return "block";
    }
    row.views = (row.views || 0) + 1;
    const profile = profileBucket(day);
    if (profile) profile.views++;
    return "counted";
  }
  function progress(opening, start, end) {
    if (opening.ms >= 3000) return;
    const needed = 3000 - opening.ms;
    opening.ms += end - start;
    if (opening.ms >= 3000) return start + needed;
  }
  function remaining(state, day, minutes, count) {
    if (arguments.length === 2) ({ minutes, count } = rules.daily(state.config, day));
    else {
      minutes = minutes || null;
      count = count || null;
    }
    return {
      ms: minutes === null ? null : Math.max(0, minutes * 60000 - total(state.days[day], "ms")),
      views: count === null ? null : Math.max(0, count - used(state, day))
    };
  }
  function total(row, field) {
    return Object.values(row || {}).reduce((sum, item) => sum + (item[field] || 0), 0);
  }
  function duration(ms) {
    const s = Math.floor(ms / 1000);
    if (s >= 3600) return Math.floor(s / 3600) + " ч " + pad(Math.floor(s / 60) % 60) + " мин";
    return Math.floor(s / 60) + " мин " + pad(s % 60) + " с";
  }
  return { labels, choices, modes, dateKey, isDay, offset, midnightAfter, shortId, settings, bucket, migrate, used,
    maintain, protection, protectionText, assertEditable, configure, decide, record, total, duration,
    historyFilter, expiredFilter, removeHistory, upgradePlayback, priorGrants, progress, remaining, validInterval,
    daily: rules.daily, scheduleWindow: rules.windowAt };
})();
if (typeof module !== "undefined") module.exports = SK;
