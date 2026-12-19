/* Недельные интервалы используют местное время. Дни цели считаются по календарю. */
const SKRules = (() => {
  function localDate(day) {
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    const date = new Date(day + "T00:00:00Z");
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day ? date : null;
  }

  function goalValue(goal, day) {
    const elapsed = Math.max(0, Math.min(goal.days,
      (localDate(day) - localDate(goal.startDate)) / 86400000));
    const days = BigInt(goal.days);
    const reduction = (BigInt(goal.start) - BigInt(goal.target)) * BigInt(elapsed) / days;
    return goal.start - Number(reduction);
  }

  function daily(config, day) {
    const goal = key => config.goals?.[key];
    const active = key => goal(key)?.enabled && day >= goal(key).startDate;
    return {
      minutes: active("minutes") ? goalValue(goal("minutes"), day) : config.dailyMinutes || null,
      count: active("count") ? goalValue(goal("count"), day) : config.dailyLimit || null
    };
  }

  function windowAt(config, now) {
    if (!config.scheduleEnabled || config.mode !== "soft") return { blocked: false, next: null };
    const minuteMs = 60000;
    const date = new Date(now);
    function blockedAt(time) {
      const current = new Date(time);
      const weekday = current.getDay();
      const lastDay = (weekday + 6) % 7;
      const minute = current.getHours() * 60 + current.getMinutes();
      const inWindow = config.schedule.some(({ days, start, end }) => {
        if (end > start) return days.includes(weekday) && minute >= start && minute < end;
        return (days.includes(weekday) && minute >= start) || (days.includes(lastDay) && minute < end);
      });
      return inWindow !== (config.scheduleMode === "allow");
    }

    const edges = new Set();
    function addEdge(day, minute) {
      const wall = Date.UTC(day.getFullYear(), day.getMonth(), day.getDate(), 0, minute);
      const guess = new Date(day);
      guess.setHours(0, minute, 0, 0);
      // В повторяющийся час у одной отметки местного времени могут быть две границы.
      for (const delta of [-86400000, 0, 86400000]) {
        const offset = new Date(+guess + delta).getTimezoneOffset();
        const edge = wall + offset * minuteMs;
        if (edge > now && new Date(edge).getTimezoneOffset() === offset) edges.add(edge);
      }
    }
    // Вчерашние интервалы могут продолжаться сегодня, а недельный цикл повторяется.
    for (let offset = -1; offset <= 8; offset++) {
      const current = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, 0);
      const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset + 1, 0);
      const before = current.getTimezoneOffset();
      if (before !== next.getTimezoneOffset() && +next > now) {
        // При переводе часов доступность может измениться прямо в момент смены смещения.
        let low = +current, high = +next;
        while (high - low > 1) {
          const mid = Math.floor((low + high) / 2);
          if (new Date(mid).getTimezoneOffset() === before) low = mid;
          else high = mid;
        }
        if (high > now) edges.add(high);
      }
      for (const rule of config.schedule) {
        if (!rule.days.includes(current.getDay())) continue;
        addEdge(current, rule.start);
        addEdge(current, rule.end + (rule.end < rule.start ? 1440 : 0));
      }
    }
    const blocked = blockedAt(now);
    const next = [...edges].sort((a, b) => a - b).find(edge => blockedAt(edge) !== blocked);
    return { blocked, next: next ?? null };
  }

  function scheduleSettings(raw) {
    const schedule = raw.schedule ?? [];
    if (!Array.isArray(schedule)) throw new Error("Проверь интервалы расписания");
    const rules = [];
    for (const rule of schedule) {
      if (!Array.isArray(rule?.days) || !rule.days.length ||
          rule.days.some(day => !Number.isInteger(day) || day < 0 || day > 6) ||
          !Number.isInteger(rule.start) || rule.start < 0 || rule.start >= 1440 ||
          !Number.isInteger(rule.end) || rule.end < 0 || rule.end > 1440 || rule.end === rule.start) {
        if (raw.scheduleEnabled) throw new Error("Выбери дни и укажи разные время начала и окончания");
        continue;
      }
      rules.push({ days: [...new Set(rule.days)], start: rule.start, end: rule.end });
    }
    if (raw.scheduleEnabled && !rules.length) throw new Error("Добавь хотя бы один интервал расписания");
    return { scheduleEnabled: raw.scheduleEnabled === true, scheduleMode: raw.scheduleMode === "allow" ? "allow" : "block",
      schedule: rules };
  }

  function goalSettings(raw) {
    const goals = {};
    for (const key of ["minutes", "count"]) {
      const goal = raw.goals?.[key];
      if (!goal) continue;
      const { start, target, days, startDate } = goal;
      if (!(Number.isSafeInteger(start) && start >= 1 && Number.isSafeInteger(target) &&
          target >= 0 && target <= start && Number.isSafeInteger(days) && days > 0 && localDate(startDate))) {
        if (goal.enabled) throw new Error("Для цели укажи дату, положительный старт и срок. Цель должна быть между нулём и стартом");
        continue;
      }
      goals[key] = { start, target, days, startDate, enabled: goal.enabled === true };
    }
    return goals;
  }

  return { daily, windowAt, scheduleSettings, goalSettings };
})();
if (typeof module !== "undefined") module.exports = SKRules;
