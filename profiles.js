/* Профили хранят настройки отдельно от общего журнала просмотров. */
const SKProfiles = (() => {
  const rules = typeof module !== "undefined" ? require("./rules.js") : SKRules;
  const numbers = [
    ["timerSeconds", "Пауза перед роликом, с", 120],
    ["dailyMinutes", "Минут просмотра в день", 1440],
    ["dailyLimit", "Роликов в день", 1000],
    ["breakAfterMinutes", "Минут просмотра до перерыва", 180],
    ["breakAfterCount", "Роликов до перерыва", 100],
    ["breakMinutes", "Длительность перерыва, мин", 120],
    ["lockHours", "Срок фиксации, ч", 2160]
  ];
  const toggles = [
    ["hideShortsEverywhere", "Скрывать карточки Shorts"],
    ["strictLimit", "Строгий лимит"]
  ];
  const questions = { off: "Выключен", reflect: "Размышление", choice: "Выбор ответа", text: "Ввод текста" };
  const base = Object.fromEntries([...numbers.map(([key]) => [key, 0]),
    ...toggles.map(([key]) => [key, false]), ["question", "off"], ["mode", "soft"]]);
  function preset(id, name, summary, settings) {
    return { id, name, summary, settings: { ...base, ...settings }, preset: true };
  }
  const presets = [
    preset("observe", "Наблюдение", "Только статистика", { mode: "observe" }),
    preset("light", "Лёгкий контроль", "60 минут в день · Пауза 5 с",
      { dailyMinutes: 60, timerSeconds: 5, question: "reflect" }),
    preset("moderate", "Умеренный контроль", "30 минут · 30 роликов · Пауза 10 с",
      { dailyMinutes: 30, dailyLimit: 30, timerSeconds: 10, question: "choice",
        breakAfterMinutes: 15, breakMinutes: 5, hideShortsEverywhere: true }),
    preset("strict", "Строгий контроль", "15 минут · 15 роликов · Пауза 15 с",
      { dailyMinutes: 15, dailyLimit: 15, timerSeconds: 15, question: "text",
        breakAfterMinutes: 5, breakMinutes: 5, hideShortsEverywhere: true, strictLimit: true }),
    preset("block", "Полная блокировка", "Shorts недоступны", { mode: "hard", hideShortsEverywhere: true })
  ];
  const list = state => [...presets, ...state.profiles];
  const find = (state, id) => list(state).find(profile => profile.id === id);
  function exceeded(settings) {
    const warnings = numbers.filter(([key, , max]) => settings[key] > max)
      .map(([key, label, max]) => [label, settings[key], max]);
    for (const [key, label, max] of [["minutes", "Цель по минутам", 1440], ["count", "Цель по роликам", 1000]]) {
      const goal = settings.goals?.[key];
      if (!goal?.enabled) continue;
      if (goal.start > max) warnings.push([label + ", старт", goal.start, max]);
      if (goal.target > max) warnings.push([label + ", итог", goal.target, max]);
      if (goal.days > 365) warnings.push([label + ", срок", goal.days, 365]);
    }
    return warnings;
  }

  function init(state, existing) {
    if (state.profiles) return false;
    state.profiles = [];
    state.activeProfileId = null;
    if (existing) {
      const { mode, timerSeconds, dailyLimit, strictLimit, hideShortsEverywhere } = state.config;
      state.profiles.push({
        id: "legacy-0.9", name: "Мои настройки 0.9.0",
        settings: { ...base, mode, timerSeconds, dailyLimit, strictLimit, hideShortsEverywhere,
          question: mode === "soft" ? "reflect" : "off" }
      });
      state.activeProfileId = "legacy-0.9";
    } else state.config.mode = "observe";
    return true;
  }

  function fixedDeadline(hours, now) {
    const until = now + hours * 3600000;
    if (!Number.isFinite(+new Date(until))) throw new Error("Слишком большой срок фиксации");
    return until;
  }

  function apply(state, profile, day, core, now) {
    const config = core.settings({ ...profile.settings, theme: state.config.theme });
    if (config.lockHours) state.fixedUntil = fixedDeadline(config.lockHours, now);
    state.activeProfileId = profile.id;
    state.config = config;
    core.maintain(state, day, now);
  }

  function change(state, msg, day, core, now = Date.now()) {
    const profile = find(state, msg.id);
    const active = state.activeProfileId === msg.id;
    if (msg.type === "selectProfile" || active || msg.activate) core.assertEditable(state, now);
    if (msg.type === "selectProfile") {
      if (!profile) throw new Error("Профиль не найден");
      apply(state, profile, day, core, now);
      return;
    }
    const index = state.profiles.findIndex(item => item.id === msg.id);
    if (msg.id !== undefined && index < 0) throw new Error("Собственный профиль не найден");
    if (msg.type === "deleteProfile") {
      if (index < 0) throw new Error("Собственный профиль не найден");
      state.profiles.splice(index, 1);
      if (active) apply(state, presets[0], day, core, now);
      return;
    }
    const name = typeof msg.name === "string" ? msg.name.trim() : "";
    if (!name || name.length > 80) throw new Error("Укажи название до 80 символов");
    const settings = { ...base, ...rules.scheduleSettings(msg.settings ?? {}),
      goals: rules.goalSettings(msg.settings ?? {}) };
    for (const [key, label] of numbers) {
      const value = msg.settings?.[key] ?? (key === "lockHours" ? 0 : undefined);
      if (!Number.isSafeInteger(value) || value < 0) throw new Error(label + " — укажи целое число от нуля");
      settings[key] = value;
    }
    for (const [key] of toggles) settings[key] = msg.settings[key] === true;
    if (settings.lockHours) {
      fixedDeadline(settings.lockHours, now);
      settings.strictLimit = false;
    }
    if (Object.hasOwn(questions, msg.settings.question)) settings.question = msg.settings.question;
    if (core.modes.includes(msg.settings.mode)) settings.mode = msg.settings.mode;
    if (exceeded(settings).length && msg.confirmed !== true) throw new Error("Подтверди значения выше рекомендаций");
    const updated = { id: profile?.id || crypto.randomUUID(), name, settings };
    if (index < 0) state.profiles.push(updated);
    else state.profiles[index] = updated;
    if (active || msg.activate) apply(state, updated, day, core, now);
  }

  return { numbers, toggles, questions, presets, base, list, find, init, change, exceeded };
})();
if (typeof module !== "undefined") module.exports = SKProfiles;
