"use strict";

let analyticsRange, analyticsProfile = "", selectedDate;
const dateLabel = date => new Date(date + "T12:00:00").toLocaleDateString("ru-RU");
const profileName = key => SKProfiles.find(state, key.slice(8))?.name ??
  (key === "profile:null" ? "Без профиля" : "Удалённый профиль");
const playbackLabel = row => SK.duration(row.ms) + " · просмотров " + row.views;
const dayLabels = { active: "Есть просмотр", inactive: "Без просмотра", missing: "Нет данных" };

function pairs(id, entries) {
  $(id).replaceChildren(...entries.flatMap(([label, value]) => {
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    description.textContent = value;
    return [term, description];
  }));
}

function list(id, entries, fallback) {
  if (!entries.length) {
    $(id).textContent = fallback;
    return;
  }
  const items = document.createElement("ul");
  for (const text of entries) {
    const item = document.createElement("li");
    item.textContent = text;
    items.append(item);
  }
  $(id).replaceChildren(items);
}

function calendarRow(date) {
  const day = SKAnalytics.day(state, date);
  if (!analyticsProfile) return day;
  const profile = day.profiles[analyticsProfile];
  return profile ? { ...profile, date, status: profile.ms || profile.views ? "active" : "inactive" } :
    { date, status: "missing" };
}

function renderCalendarDetail() {
  const day = calendarRow(selectedDate);
  $("calendar-detail").textContent = dateLabel(selectedDate) + " · " +
    (day.status === "missing" ? dayLabels.missing :
      playbackLabel(day) + (!analyticsProfile ? " · открытий " + day.attempts + " · блокировок " + day.blocks : ""));
  for (const button of $("calendar-days").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.date === selectedDate));
  }
}

function renderCalendar() {
  const first = $("calendar-month").value + "-01";
  const date = new Date(first + "T12:00:00");
  const offset = (date.getDay() + 6) % 7;
  const days = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  const nodes = Array.from({ length: offset }, () => document.createElement("span"));
  for (let i = 0; i < days; i++) {
    const day = calendarRow(SK.offset(first, i));
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sk-button";
    button.dataset.date = day.date;
    button.dataset.status = day.status;
    button.textContent = (i + 1) + " " + { active: "●", inactive: "○", missing: "—" }[day.status];
    button.setAttribute("aria-label", dateLabel(day.date) + " · " + dayLabels[day.status]);
    button.onclick = () => {
      selectedDate = day.date;
      renderCalendarDetail();
    };
    nodes.push(button);
  }
  $("calendar-days").replaceChildren(...nodes);
  renderCalendarDetail();
}

function renderCharts(report) {
  const hours = Array.from({ length: 24 }, (_, hour) => {
    const label = String(hour).padStart(2, "0");
    const value = report.hours[hour] || 0;
    return { label, title: label + ":00 · " + SK.duration(value), value, missing: !report.totals.trackedMs };
  });
  SKUI.chart($("hour-chart"), hours, $("hour-note"));
  $("hour-note").querySelector("p").textContent = report.totals.trackedMs ?
    "Измерено по часам · " + SK.duration(report.totals.trackedMs) : "Нет почасовых данных за период.";

  const { previous, recent, changeMs, changePercent } = SKAnalytics.completedWeeks(state);
  const weeks = [previous, recent].map(week => {
    const label = dateLabel(week.days[0].date).slice(0, 5) + "–" + dateLabel(week.days[6].date).slice(0, 5);
    const missing = week.days.every(day => day.status === "missing");
    return { label, title: label + " · " + (missing ? "нет данных" : SK.duration(week.ms)), value: week.ms, missing };
  });
  SKUI.chart($("comparison-chart"), weeks, $("comparison-note"));
  const sign = changeMs < 0 ? "−" : changeMs > 0 ? "+" : "";
  const percent = changePercent === null ? "" : " · " +
    new Intl.NumberFormat("ru-RU", { signDisplay: "exceptZero", maximumFractionDigits: 1 }).format(changePercent) + "%";
  $("comparison-note").querySelector("p").textContent = changeMs === null ? "Данных для сравнения недостаточно." :
    "Изменение · " + sign + SK.duration(Math.abs(changeMs)) + percent;
}

function renderAnalytics() {
  const today = SK.dateKey();
  if (!analyticsRange) {
    analyticsRange = { from: today.slice(0, 7) + "-01", to: today };
    $("analytics-from").value = analyticsRange.from;
    $("analytics-to").value = today;
    $("calendar-month").value = today.slice(0, 7);
    selectedDate = today;
  }
  const report = SKAnalytics.report(state, analyticsRange);
  const profiles = new Map(SKProfiles.list(state).map(profile => ["profile:" + profile.id, profile.name]));
  for (const key of Object.keys(report.profiles)) profiles.set(key, profileName(key));
  if (analyticsProfile && !profiles.has(analyticsProfile)) profiles.set(analyticsProfile, profileName(analyticsProfile));
  const selector = $("analytics-profile");
  const draft = selector.value;
  const options = [["", "Все профили"], ...profiles];
  if (options.length !== selector.options.length ||
      options.some(([value, name], i) => value !== selector.options[i]?.value || name !== selector.options[i]?.text)) {
    selector.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
    selector.value = profiles.has(draft) ? draft : analyticsProfile;
  }

  const { totals } = report;
  $("period-title").textContent = dateLabel(analyticsRange.from) + " – " + dateLabel(analyticsRange.to) +
    (analyticsProfile ? " · " + profileName(analyticsProfile) : "");
  const scope = analyticsProfile ? report.profiles[analyticsProfile] : report.days.length ? totals : null;
  const stats = scope ? [["Время просмотра", SK.duration(scope.ms)], ["Просмотры", scope.views]] :
    [["Время и просмотры", "Нет данных за период"]];
  if (!analyticsProfile && scope) stats.push(
    ["Открытия", totals.attempts], ["Блокировки", totals.blocks], ["Добровольные выходы", totals.exits],
    ["Прежние разрешения", totals.priorGrants],
    ["Средняя длительность", totals.averageViewMs === null ? "Нет данных" : SK.duration(totals.averageViewMs)],
    ["Сеансы", report.sessions.length || (totals.trackedMs ? "0" : "Нет данных")],
    ["Дни без превышения", totals.compliantDays], ["Дней подряд · рекорд за период", totals.longestStreak]);
  pairs("period-totals", stats);

  renderCalendar();
  for (const id of ["activity-hours", "weekly-comparison", "analytics-details"]) $(id).hidden = !!analyticsProfile;
  if (analyticsProfile) return;
  renderCharts(report);
  list("analytics-sessions", report.sessions.map(session => new Date(session.start).toLocaleString("ru-RU", {
    dateStyle: "short", timeStyle: "short"
  }) + " · " + SK.duration(session.ms)), "Нет данных о сеансах.");
  pairs("analytics-reasons", Object.keys(report.reasons).length ?
    Object.entries(SK.choices).map(([key, title]) => [title, report.reasons[key] || 0]) :
    [["Ответы", "Нет сохранённых ответов"]]);
  const breakdown = Object.entries(report.profiles).map(([key, value]) => [profileName(key), playbackLabel(value)]);
  pairs("analytics-profiles", breakdown.length ? breakdown : [["Профили", "Нет данных"]]);
  list("analytics-limits", report.days.flatMap(day => day.limits.map(rule =>
    dateLabel(day.date) + " · " + (rule.profileId ? profileName("profile:" + rule.profileId) : "Без профиля") +
    " · лимит " + [rule.minutes === null ? "" : rule.minutes + " мин" + (rule.minuteGoal ? " по цели" : ""),
      rule.count === null ? "" : rule.count + " рол." + (rule.countGoal ? " по цели" : "")].filter(Boolean).join(" / ") +
    " · расход за день " + playbackLabel(day))), "Нет записей о действовавших лимитах.");
}

if (panel) {
  document.body.classList.add("management");
  $("panel-nav").hidden = false;
  $("open-panel").hidden = true;
  $("manage-profiles").hidden = true;
  $("panel-nav").onclick = event => {
    const next = event.target.closest("[data-screen]")?.dataset.screen;
    if (next) run(async () => {
      await refresh(next === "settings");
      screen(next);
    });
  };
  $("analytics-period").onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const range = { from: $("analytics-from").value, to: $("analytics-to").value };
      SK.historyFilter(range);
      analyticsRange = range;
      analyticsProfile = $("analytics-profile").value;
      $("calendar-month").value = range.to.slice(0, 7);
      selectedDate = range.to;
      await refresh();
    });
  };
  $("calendar-month").onchange = () => {
    if (!$("calendar-month").value) $("calendar-month").value = selectedDate.slice(0, 7);
    selectedDate = $("calendar-month").value + "-01";
    renderCalendar();
  };
}

run(() => refresh());
