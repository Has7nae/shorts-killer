/* Детализация хранится отдельно от счётчиков, используемых для ограничений. */
const SKAnalytics = (core => {
  const { choices } = core;
  const minute = 60000;
  const keyOf = time => core.dateKey(new Date(time));
  const increment = (row, key, value = 1) => { row[key] = (row[key] || 0) + value; };

  function detail(state, day) {
    const days = state.analyticsDays ??= {};
    return days[day] ??= {};
  }

  function trackOpening(state, tab, key) {
    if (!Number.isSafeInteger(tab) || typeof key !== "string" || !/^[\w.-]{1,80}$/.test(key)) return;
    const openings = state.analyticsOpenings ??= {};
    if (openings[tab]?.key !== key) openings[tab] = { key };
    return openings[tab];
  }

  function trackAccess(state, day, msg, action, opening) {
    if (action === "block") {
      // Повторная проверка в том же окне обновляет причину, но не счётчик.
      if (!msg.wasBlocked && !opening?.blocked) {
        core.bucket(state, day, state.config.mode).blocks++;
      }
      if (opening) {
        opening.blocked = true;
        delete opening.question;
      }
      return;
    }
    if (!opening) return;
    delete opening.blocked;
    if (action === "ask") opening.question = state.config.question;
    else {
      if (msg.type === "allow" && state.config.question === "choice" && opening.question === "choice" &&
          Object.hasOwn(choices, msg.choice)) {
        const row = detail(state, day);
        increment(row.reasons ??= {}, msg.choice);
      }
      delete opening.question;
    }
  }

  function trackLimits(state, day, confirmed = false) {
    if (state.config.mode !== "soft") return;
    const { minutes, count } = core.daily(state.config, day);
    if (minutes === null && count === null) return;
    const row = detail(state, day);
    const rule = { profileId: state.activeProfileId ?? null, minutes, count };
    const goalActive = key => state.config.goals?.[key]?.enabled && day >= state.config.goals[key].startDate;
    if (goalActive("minutes")) rule.minuteGoal = true;
    if (goalActive("count")) rule.countGoal = true;
    const rules = row.limits ??= [];
    if (!rules.some(item => Object.keys(rule).length === Object.keys(item).length &&
        Object.keys(rule).every(key => item[key] === rule[key]))) rules.push(rule);
    if (confirmed) row.limitedActivity = true;
    const ms = core.total(state.days[day], "ms");
    if ((minutes !== null && ms > minutes * minute) || (count !== null && core.used(state, day) > count)) {
      row.exceeded = true;
    }
  }

  // Отрезки уже разделены по местным суткам. Повторный час при переводе часов
  // попадает в ту же строку почасовой сводки.
  function recordHours(hours, start, end) {
    const first = new Date(start).getHours();
    const last = new Date(end - 1).getHours();
    if (first === last) {
      increment(hours, first, end - start);
      return;
    }
    let lo = start, hi = end - 1;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (new Date(mid).getHours() === first) lo = mid;
      else hi = mid;
    }
    increment(hours, first, hi - start);
    increment(hours, last, end - hi);
  }

  function record(state, start, end, sessionStart, viewedAt, opening) {
    const day = keyOf(start);
    const row = detail(state, day);
    const ms = end - start;
    increment(row, "trackedMs", ms);
    recordHours(row.hours ??= {}, start, end);
    increment(row.sessions ??= {}, sessionStart, ms);
    if (!opening) return;
    if (opening.viewDay !== undefined) {
      // Очистка истории может удалить дату засчитанного просмотра во время воспроизведения.
      const view = state.analyticsDays[opening.viewDay];
      if (view && opening.measured) increment(view, "viewedMs", ms);
      return;
    }
    const pending = opening.pending ??= {};
    increment(pending, day, ms);
    if (viewedAt === undefined) return;
    // Время до порога и повторы относятся к дате засчитанного просмотра.
    opening.viewDay = keyOf(viewedAt);
    const total = Object.values(pending).reduce((sum, value) => sum + value, 0);
    if (total >= 3000) {
      const view = detail(state, opening.viewDay);
      increment(view, "measuredViews");
      increment(view, "viewedMs", total);
      opening.measured = true;
    }
    delete opening.pending;
  }

  function day(state, date) {
    const modes = state.days[date], legacy = state.legacy[date];
    const row = state.analyticsDays?.[date];
    const ms = core.total(modes, "ms");
    const views = core.total(modes, "views");
    const hasViewTime = views > 0 && row?.measuredViews === views;
    const trackedMs = row?.trackedMs || 0;
    return {
      date, status: ms || views ? "active" : modes || legacy || row ? "inactive" : "missing",
      ms, views, trackedMs,
      viewedMs: hasViewTime ? row.viewedMs : null,
      averageViewMs: hasViewTime ? row.viewedMs / views : null,
      attempts: core.total(modes, "attempts") + (legacy?.attempts || 0),
      grants: core.total(modes, "grants"),
      blocks: core.total(modes, "blocks"),
      exits: core.total(modes, "exits"),
      priorGrants: core.priorGrants(state, date),
      hours: row?.hours ?? {}, sessions: row?.sessions ?? {}, reasons: row?.reasons ?? {},
      profiles: state.profileDays?.[date] ?? {},
      limits: row?.limits ?? [],
      withinLimits: row?.exceeded ? false : row?.limitedActivity && trackedMs === ms ? true : null
    };
  }

  function week(state, today = core.dateKey()) {
    const days = Array.from({ length: 7 }, (_, i) => day(state, core.offset(today, i - 6)));
    return { days, ms: days.reduce((sum, row) => sum + row.ms, 0) };
  }

  function completedWeeks(state, today = core.dateKey()) {
    const weekday = new Date(today + "T12:00:00").getDay();
    const sunday = core.offset(today, -(weekday || 7));
    const recent = week(state, sunday);
    const previous = week(state, core.offset(sunday, -7));
    const comparable = [recent, previous].every(period => period.days.some(row => row.status !== "missing"));
    const changeMs = comparable ? recent.ms - previous.ms : null;
    return { previous, recent, changeMs, changePercent: comparable && previous.ms ? changeMs / previous.ms * 100 : null };
  }

  function report(state, range = { all: true }) {
    const includes = core.historyFilter(range);
    const dates = new Set([...Object.keys(state.days), ...Object.keys(state.legacy),
      ...Object.keys(state.analyticsDays ?? {})]);
    const days = [...dates].filter(includes).sort().map(date => day(state, date));
    const totals = { ms: 0, views: 0, trackedMs: 0, viewedMs: 0, attempts: 0, grants: 0,
      blocks: 0, exits: 0, priorGrants: 0, compliantDays: 0, longestStreak: 0 };
    const hours = {}, sessions = {}, reasons = {}, profiles = {};
    let streak = 0, previous, missingViewTime = false;
    for (const row of days) {
      for (const key of ["ms", "views", "trackedMs", "viewedMs", "attempts", "grants", "blocks", "exits", "priorGrants"]) {
        totals[key] += row[key] ?? 0;
      }
      if (row.views && row.viewedMs === null) missingViewTime = true;
      for (const [source, target] of [[row.hours, hours], [row.sessions, sessions], [row.reasons, reasons]]) {
        for (const [key, value] of Object.entries(source)) increment(target, key, value);
      }
      for (const [key, profile] of Object.entries(row.profiles)) {
        const total = profiles[key] ??= { ms: 0, views: 0 };
        total.ms += profile.ms;
        total.views += profile.views;
      }
      if (row.withinLimits) {
        totals.compliantDays++;
        streak = previous === core.offset(row.date, -1) ? streak + 1 : 1;
        totals.longestStreak = Math.max(totals.longestStreak, streak);
        previous = row.date;
      }
    }
    if (!totals.views || missingViewTime) totals.viewedMs = null;
    totals.averageViewMs = totals.viewedMs === null ? null : totals.viewedMs / totals.views;
    return { days, totals, hours, reasons, profiles,
      sessions: Object.entries(sessions).map(([start, ms]) => ({ start: Number(start), ms })).sort((a, b) => a.start - b.start) };
  }

  function csv(report) {
    const lines = ["date,playback_ms,attempts,views,blocks,explicit_exits,soft_grants,prior_grants,viewed_ms,mean_view_ms,measured_playback_ms,within_limits,bored,habit,rest"];
    for (const row of report.days) {
      lines.push([row.date, row.ms, row.attempts, row.views, row.blocks, row.exits, row.grants, row.priorGrants,
        row.viewedMs, row.averageViewMs, row.trackedMs, row.withinLimits === null ? null : Number(row.withinLimits),
        ...Object.keys(choices).map(key => row.reasons[key] || 0)].join(","));
    }
    return lines.join("\r\n") + "\r\n";
  }

  return { trackOpening, trackAccess, trackLimits, record, day, week, completedWeeks, report, csv };
})(typeof module !== "undefined" ? require("./core.js") : SK);
if (typeof module !== "undefined") module.exports = SKAnalytics;
