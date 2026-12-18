/* Shared logic for the worker, popup, content script and Node tests. */
const SK = (() => {
  "use strict";
  const labels = { observe: "Наблюдение", soft: "Мягкий", hard: "Жёсткий" };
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
  function shortId(path) {
    return /^\/shorts\/([\w-]+)\/?$/.exec(path)?.[1] || null;
  }
  const clamp = (n, min, max, fallback) => Number.isFinite(n)
    ? Math.max(min, Math.min(max, Math.floor(n))) : fallback;
  function settings(raw = {}) {
    return {
      mode: modes.includes(raw.mode) ? raw.mode : "soft",
      timerSeconds: clamp(raw.timerSeconds, 3, 60, 10),
      dailyLimit: clamp(raw.dailyLimit, 0, 50, 5),
      strictLimit: !!raw.strictLimit,
      hideShortsEverywhere: !!raw.hideShortsEverywhere
    };
  }
  function bucket(state, day, mode) {
    const row = state.days[day] ??= {};
    return row[mode] ??= { attempts: 0, grants: 0, blocks: 0, exits: 0, ms: 0 };
  }
  function migrate(data, today) {
    const old = data.settings || {};
    const state = { config: settings(old), days: {}, legacy: {}, locked: null };
    // Old "watched" events mean permission granted, never minutes or completed views.
    for (const [k, e] of Object.entries(data)) {
      if (!k.startsWith("shortsKillerEvent:") || !/^\d{4}-\d\d-\d\d$/.test(e?.date)) continue;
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
    return (state.days[day]?.soft?.grants || 0) + (state.legacy[day]?.grants || 0);
  }
  function exhausted(state, day) {
    return state.config.dailyLimit > 0 && used(state, day) >= state.config.dailyLimit;
  }
  function maintain(state, today) {
    const start = offset(today, -59);
    for (const rows of [state.days, state.legacy]) {
      for (const day in rows) if (day < start) delete rows[day];
    }
    if (state.locked !== today) state.locked = null;
    if (state.config.strictLimit && exhausted(state, today)) state.locked = today;
    if (state.locked && state.config.mode === "observe") state.config.mode = "soft";
  }
  function configure(state, patch, today) {
    maintain(state, today);
    const next = settings({ ...state.config, ...patch });
    if (state.locked && (!next.strictLimit || next.dailyLimit !== state.config.dailyLimit ||
        next.mode === "observe")) throw new Error("Строгий лимит действует до полуночи");
    state.config = next;
    maintain(state, today);
  }
  function decide(state, day, action) {
    maintain(state, day);
    const mode = state.config.mode;
    const row = bucket(state, day, mode);
    if (action === "enter") row.attempts++;
    if (mode === "observe") return "play";
    if (mode === "hard" || exhausted(state, day)) {
      row.blocks++;
      return "block";
    }
    if (action !== "allow") return "ask";
    row.grants++;
    maintain(state, day);
    return "play";
  }
  // Split a short wall-clock interval at local midnight.
  function record(state, mode, start, end) {
    if (!modes.includes(mode) || !Number.isFinite(start) || !Number.isFinite(end) ||
        end <= start || end - start > 10000) return;
    const midnight = new Date(end);
    midnight.setHours(0, 0, 0, 0);
    if (start < +midnight) bucket(state, dateKey(new Date(start)), mode).ms += +midnight - start;
    if (end > Math.max(start, +midnight))
      bucket(state, dateKey(new Date(end)), mode).ms += end - Math.max(start, +midnight);
  }
  function total(row, field) {
    return Object.values(row || {}).reduce((sum, item) => sum + item[field], 0);
  }
  function duration(ms) {
    const s = Math.floor(ms / 1000);
    if (s >= 3600) return Math.floor(s / 3600) + " ч " + pad(Math.floor(s / 60) % 60) + " мин";
    return Math.floor(s / 60) + " мин " + pad(s % 60) + " с";
  }
  function csv(state) {
    const lines = ["date,mode,playback_ms,attempts,soft_grants,blocks,explicit_exits"];
    for (const date of Object.keys(state.days).sort()) {
      for (const [mode, r] of Object.entries(state.days[date])) {
        lines.push([date, mode, r.ms, r.attempts, r.grants, r.blocks, r.exits].join(","));
      }
    }
    return lines.join("\r\n") + "\r\n";
  }
  return { labels, modes, dateKey, offset, shortId, settings, bucket, migrate, used,
    maintain, configure, decide, record, total, duration, csv };
})();
if (typeof module !== "undefined") module.exports = SK;
