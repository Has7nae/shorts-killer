/* Формат копии версионируется отдельно от рабочего журнала. */
const SKBackup = ((core, profiles, rules, events) => {
  const format = "shorts-killer-backup";
  const maxBytes = 12 * 1024 * 1024;
  const encoder = new TextEncoder();
  const profileId = /^[\w.-]{1,80}$/;
  const profileKey = /^profile:(?:[\w.-]{1,80})$/;
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const timestamp = value => integer(value) && Number.isFinite(+new Date(value));
  const boolean = value => typeof value === "boolean";
  const nullable = test => value => value === null || test(value);
  const enumOf = options => value => options.includes(value);
  const invalid = () => { throw new Error("Повреждены или несовместимы данные резервной копии."); };

  function entries(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
    return Object.entries(value);
  }

  function fields(value, spec) {
    const source = new Map(entries(value));
    const result = {};
    for (const [key, test] of Object.entries(spec)) {
      if (!source.has(key)) continue;
      const item = source.get(key);
      if (!test(item)) invalid();
      result[key] = item;
    }
    return result;
  }

  function map(value, testKey, convert) {
    return Object.fromEntries(entries(value).map(([key, item]) => {
      if (!testKey(key)) invalid();
      return [key, convert(item)];
    }));
  }

  function counter(value) {
    if (!integer(value)) invalid();
    return value;
  }

  const counters = names => Object.fromEntries(names.map(name => [name, integer]));
  const dailyFields = counters(["attempts", "grants", "blocks", "exits", "ms", "views", "priorGrants"]);
  const withCounters = (value, spec, required) => {
    const row = fields(value, spec);
    if (required.some(key => row[key] === undefined)) invalid();
    return row;
  };
  const isProfileId = value => typeof value === "string" && profileId.test(value);
  const clockKey = key => /^(0|[1-9]\d*)$/.test(key) && timestamp(Number(key));

  function config(value) {
    return core.settings({
      ...fields(value, {
        ...counters(profiles.numbers.map(([key]) => key)),
        theme: enumOf(["system", "light", "dark"]), mode: enumOf(core.modes),
        question: enumOf(Object.keys(profiles.questions)), strictLimit: boolean, hideShortsEverywhere: boolean,
        scheduleEnabled: boolean, scheduleMode: enumOf(["allow", "block"]),
        schedule: Array.isArray, goals: goals => goals && typeof goals === "object" && !Array.isArray(goals)
      }),
      ...rules.scheduleSettings(value), goals: rules.goalSettings(value)
    });
  }

  function detail(value) {
    const result = fields(value, {
      ...counters(["trackedMs", "measuredViews", "viewedMs"]), limitedActivity: boolean, exceeded: boolean
    });
    if (value.hours !== undefined) result.hours = map(value.hours, key => /^(?:[0-9]|1\d|2[0-3])$/.test(key), counter);
    if (value.sessions !== undefined) result.sessions = map(value.sessions, clockKey, counter);
    if (value.reasons !== undefined) result.reasons = map(value.reasons, key => Object.hasOwn(core.choices, key), counter);
    if (value.limits !== undefined) {
      if (!Array.isArray(value.limits)) invalid();
      result.limits = value.limits.map(rule => {
        const clean = fields(rule, { profileId: nullable(isProfileId), minutes: nullable(integer),
          count: nullable(integer), minuteGoal: boolean, countGoal: boolean });
        if (clean.profileId === undefined || clean.minutes === undefined || clean.count === undefined) invalid();
        return clean;
      });
    }
    return result;
  }

  function journal(value) {
    if (value?.schemaVersion !== 1 || !Array.isArray(value.profiles) || !Object.hasOwn(value, "activeProfileId") ||
        !Object.hasOwn(value, "retentionDays")) invalid();
    const clean = {
      schemaVersion: 1,
      ...fields(value, { activeProfileId: nullable(isProfileId), retentionDays: nullable(integer),
        locked: nullable(core.isDay), fixedUntil: timestamp, lastBreakUntil: timestamp }),
      config: config(value.config),
      profiles: [],
      days: map(value.days, key => core.isDay(key), row =>
        map(row, key => core.modes.includes(key), mode =>
          withCounters(mode, dailyFields, ["attempts", "grants", "blocks", "exits", "ms"]))),
      legacy: map(value.legacy, key => core.isDay(key), row =>
        withCounters(row, counters(["attempts", "grants"]), ["attempts", "grants"])),
      profileDays: map(value.profileDays, key => core.isDay(key), row =>
        map(row, key => profileKey.test(key), item => withCounters(item, counters(["ms", "views"]), ["ms", "views"]))),
      analyticsDays: map(value.analyticsDays ?? {}, key => core.isDay(key), detail)
    };
    const ids = new Set(profiles.presets.map(profile => profile.id));
    for (const item of value.profiles) {
      const profile = fields(item, { id: isProfileId, name: name => typeof name === "string" &&
        !!name.trim() && name.length <= 80 });
      if (!profile.id || !profile.name || ids.has(profile.id)) invalid();
      ids.add(profile.id);
      const { theme, ...settings } = config(item.settings);
      clean.profiles.push({ ...profile, settings });
    }
    if (clean.activeProfileId !== null && !ids.has(clean.activeProfileId)) invalid();
    if (value.session !== undefined) {
      const session = fields(value.session, { ...counters(["ms", "views"]), lastAt: timestamp, startAt: timestamp, until: timestamp });
      if (session.ms === undefined || session.views === undefined || session.lastAt === undefined || session.until === undefined) invalid();
      clean.session = { ...session, finish: null };
    }
    return clean;
  }

  async function digest(text) {
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async function encode(state, notificationSettings) {
    const data = { journal: journal(state), notificationSettings: events.settings(notificationSettings) };
    const checksum = await digest(JSON.stringify(data));
    return JSON.stringify({ format, version: 1, data, checksum }) + "\n";
  }

  async function decode(text, today) {
    if (typeof text !== "string" || text.length > maxBytes || encoder.encode(text).length > maxBytes) {
      throw new Error("Выбери файл копии размером до 12 МБ.");
    }
    let file;
    try { file = JSON.parse(text); }
    catch { throw new Error("Не удалось прочитать файл JSON."); }
    if (file?.format !== format || file.version !== 1) throw new Error("Формат или версия копии не поддерживается.");
    if (!file.data || file.checksum !== await digest(JSON.stringify(file.data))) {
      throw new Error("Контрольная сумма копии не совпадает.");
    }
    const restored = journal(file.data.journal);
    core.expiredFilter(restored.retentionDays, today);
    return { journal: restored, notificationSettings: events.settings(file.data.notificationSettings) };
  }

  return { maxBytes, encode, decode };
})(typeof module !== "undefined" ? require("./core.js") : SK,
   typeof module !== "undefined" ? require("./profiles.js") : SKProfiles,
   typeof module !== "undefined" ? require("./rules.js") : SKRules,
   typeof module !== "undefined" ? require("./events.js") : SKEvents);
if (typeof module !== "undefined") module.exports = SKBackup;
