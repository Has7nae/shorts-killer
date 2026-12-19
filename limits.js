/* Дневные ограничения и перерывы проверяются в очереди фонового процесса. */
const SKLimits = ((core, analytics) => {
  const msPerMinute = 60000;
  function startBreak(state, until) {
    state.session.until = until;
    state.lastBreakUntil = until;
  }

  function sessionAt(state, now) {
    const config = state.config;
    const hasBreak = config.mode === "soft" && (config.breakAfterMinutes || config.breakAfterCount);
    const rest = ((hasBreak && config.breakMinutes) || 5) * msPerMinute;
    const session = state.session;
    if (!session || (session.until ? now >= session.until : now - session.lastAt >= rest)) {
      state.session = { ms: 0, views: 0, lastAt: now, until: 0, finish: null };
    }
    return state.session;
  }

  function status(state, now, opening) {
    const config = state.config;
    if (config.mode === "observe") return null;
    if (config.mode === "hard") return { reason: "hard" };
    const window = core.scheduleWindow(config, now);
    if (window.blocked) return { reason: "schedule", until: window.next };
    const day = core.dateKey(new Date(now));
    const remaining = core.remaining(state, day);
    const midnight = core.midnightAfter(now);
    if (remaining.ms === 0) return { reason: "dailyTime", until: midnight };
    if (remaining.views === 0 &&
        !(opening && state.lastDailyView?.day === day && state.lastDailyView.opening === opening)) {
      return { reason: "dailyCount", until: midnight };
    }
    const session = sessionAt(state, now);
    if (session.until > now) return { reason: "break", until: session.until };
    if (!config.breakMinutes) return null;
    const timeReached = config.breakAfterMinutes && session.ms >= config.breakAfterMinutes * msPerMinute;
    const countReached = config.breakAfterCount && session.views >= config.breakAfterCount;
    if (timeReached || (countReached && !session.finish)) {
      startBreak(state, now + config.breakMinutes * msPerMinute);
      return { reason: "break", until: session.until };
    }
    if (countReached && session.finish !== opening) {
      return { reason: "break", until: session.lastAt + config.breakMinutes * msPerMinute };
    }
    return null;
  }

  function decision(state, msg, now, tracking) {
    const day = core.dateKey(new Date(now));
    const denial = status(state, now, msg.opening);
    const action = core.decide(state, day, msg.type, !!denial, now, !tracking && msg.wasBlocked !== true);
    if (tracking) analytics.trackAccess(state, day, msg, action, tracking);
    analytics.trackLimits(state, day);
    const result = { ...denial, action, used: core.used(state, day) };
    if (action === "ask") {
      const { question, timerSeconds } = state.config;
      result.prompt = { question, timerSeconds };
    }
    return result;
  }

  function boundary(state, now, opening) {
    if (!opening) return false;
    const daily = state.lastDailyView?.opening === opening;
    const session = state.session?.finish === opening;
    if (daily) delete state.lastDailyView;
    if (session) {
      state.session.finish = null;
      if (state.config.breakMinutes) startBreak(state, now + state.config.breakMinutes * msPerMinute);
    }
    return daily || session;
  }

  function playback(state, msg, now, tracking) {
    const { mode, start, end, profileId, viewedAt, opening } = msg;
    if (!core.validInterval(start, end) || !core.modes.includes(mode) || mode === "hard") return null;
    const config = state.config;
    // Отрезок из прежнего профиля может прийти уже после переключения.
    const current = profileId === state.activeProfileId && mode === config.mode;
    const enforce = current && mode === "soft";
    let action;
    let from = start;
    while (from < end) {
      const day = core.dateKey(new Date(from));
      const midnight = core.midnightAfter(from);
      const sliceEnd = Math.min(end, midnight);
      const session = sessionAt(state, from);
      if (enforce) {
        const denied = status(state, from, opening);
        if (denied) return { ...denied, action: "block" };
      }
      const dailyLeft = enforce ? (core.remaining(state, day).ms ?? Infinity) : Infinity;
      const sessionLeft = enforce && config.breakMinutes && config.breakAfterMinutes ?
        config.breakAfterMinutes * msPerMinute - session.ms : Infinity;
      const scheduleEdge = enforce ? (core.scheduleWindow(config, from).next ?? Infinity) : Infinity;
      const to = Math.min(sliceEnd, from + dailyLeft, from + sessionLeft, scheduleEdge);
      const crossed = viewedAt > from && viewedAt <= to;
      const viewDay = crossed ? core.dateKey(new Date(viewedAt)) : day;
      const countLimit = enforce ? core.daily(config, viewDay).count : null;
      const counted = core.record(state, mode, from, to, profileId,
        crossed && countLimit !== 0 ? viewedAt : undefined, countLimit ?? 0, false);
      if (to > from) {
        session.startAt ??= from;
        analytics.record(state, from, to, session.startAt, counted === "counted" ? viewedAt : undefined, tracking);
        session.ms += to - from;
        session.lastAt = Math.max(to, session.lastAt);
        analytics.trackLimits(state, day, enforce);
      }
      if (counted === "counted") {
        action = counted;
        if (viewDay !== day) analytics.trackLimits(state, viewDay, enforce);
        session.views++;
        if (enforce && opening && countLimit !== null && core.used(state, viewDay) >= countLimit) {
          state.lastDailyView = { day: viewDay, opening };
        }
        if (enforce && opening && config.breakMinutes && config.breakAfterCount &&
            session.views >= config.breakAfterCount) session.finish = opening;
      }
      const timeBreak = enforce && to === from + sessionLeft;
      if (timeBreak) {
        startBreak(state, Math.max(to, now) + config.breakMinutes * msPerMinute);
      }
      if (enforce && (to === scheduleEdge || to === from + dailyLeft || timeBreak)) {
        const denied = status(state, to, opening);
        if (denied) return { ...denied, action: "block" };
      }
      // Страховка для старых вкладок, которые не присылают идентификатор открытия.
      if (counted === "block") return { reason: "dailyCount", until: core.midnightAfter(viewedAt), action: "block" };
      from = sliceEnd;
    }
    return action ? { action, finish: !!(opening &&
      (state.lastDailyView?.opening === opening || state.session?.finish === opening)) } : null;
  }

  return { status, decision, boundary, playback };
})(typeof module !== "undefined" ? require("./core.js") : SK,
   typeof module !== "undefined" ? require("./analytics.js") : SKAnalytics);
if (typeof module !== "undefined") module.exports = SKLimits;
