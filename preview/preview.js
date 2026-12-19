"use strict";
// Сценарии макета используют только память страницы. Доступ к данным расширения не нужен.
const $ = id => document.getElementById(id);
const presets = [
  ["Наблюдение", "Только статистика", 0, 0, "M2 12Q12 -3 22 12Q12 27 2 12ZM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0"],
  ["Лёгкий контроль", "60 минут в день · Пауза 5 с", 60, 0, "M5 19C1 7 11 4 21 3C21 14 17 21 5 19ZM3 21L15 10"],
  ["Умеренный контроль", "30 минут · 30 роликов · Пауза 10 с", 30, 30, "M3 7H7M11 7H21M3 17H13M17 17H21M7 4V10M17 14V20"],
  ["Строгий контроль", "15 минут · 15 роликов · Пауза 15 с", 15, 15, "M12 2L20 5V11Q20 18 12 22Q4 18 4 11V5ZM8 12L11 15L16 9"],
  ["Полная блокировка", "Shorts недоступны", 0, 0, "M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M6 6L18 18"]
];
const profiles = presets.map(([name, , minutes, count]) => ({ name, minutes, count }));
let active = 1;
let view = "start";
let example = "normal";

function choose(index) {
  active = index;
  for (const [i, button] of Array.from($("presets").children).entries()) {
    button.setAttribute("aria-pressed", String(i === index));
  }
}
for (const [i, [name, description, , , icon]] of presets.entries()) {
  const button = document.createElement("button");
  button.className = "sk-button";
  // Разметка и пути пиктограмм заданы статически. Название своего профиля выводится через textContent.
  button.innerHTML = '<svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
    icon + '"/></svg><span>' + name + '<small>' + description + '</small></span>';
  button.onclick = () => choose(i);
  $("presets").append(button);
}

function stats() {
  const profile = profiles[active];
  const empty = example === "empty";
  const exhausted = example === "limit" || example === "locked";
  const time = empty ? 0 : exhausted ? profile.minutes || 30 : 12;
  const views = empty ? 0 : exhausted ? profile.count || 24 : 9;
  return { profile, empty, time, views, locked: example === "locked",
    reached: !!((profile.minutes && time >= profile.minutes) || (profile.count && views >= profile.count)) };
}

function remaining(label, used, limit, unit) {
  if (!limit) return;
  const row = document.createElement("div");
  row.className = "sk-row";
  const text = document.createElement("b");
  text.textContent = Math.max(0, limit - used) + unit + " из " + limit;
  row.append(label, text);
  const bar = document.createElement("progress");
  bar.max = limit;
  bar.value = Math.max(0, limit - used);
  bar.setAttribute("aria-label", label);
  $("remaining").append(row, bar);
}

function overview() {
  const { profile, empty, time, views, locked, reached } = stats();
  const compact = view === "popup";
  const blocked = active === 4;
  $("overview").classList.toggle("compact", compact);
  $("open-settings").hidden = !compact;
  $("state-control").hidden = compact;
  $("state").value = example;
  $("limits").hidden = compact || blocked;
  $("chart").hidden = empty;
  $("empty").hidden = !empty;
  $("duration").textContent = time + " мин";
  $("opens").textContent = empty ? 0 : views + 5;
  $("views").textContent = views;
  $("blocks").textContent = empty ? 0 : reached || blocked ? 4 : 2;
  const values = [32, 18, 27, 21, 14, 23, time];
  SKUI.chart($("chart"), values.map((value, i) => ({
    label: ["сб", "вс", "пн", "вт", "ср", "чт", "пт"][i],
    title: (12 + i) + " декабря · " + value + " мин", value
  })), $("chart-note"));
  $("week").textContent = (empty ? 0 : values.reduce((a, b) => a + b)) + " мин";
  $("profile").replaceChildren(...profiles.map((item, i) => {
    const option = new Option(item.name.length > 26 ? "Свой профиль " + (i - presets.length + 1) : item.name, i);
    option.title = item.name;
    return option;
  }));
  $("profile-name").hidden = profile.name.length <= 26;
  $("profile-name").textContent = profile.name;
  $("profile").value = active;
  $("profile").disabled = locked;
  $("name-row").hidden = active < presets.length;
  $("name").value = profile.name;
  $("minutes").value = profile.minutes;
  $("count").value = profile.count;
  for (const id of ["name", "minutes", "count", "save"]) $(id).disabled = locked;
  $("feedback").textContent = "";
  $("remaining").replaceChildren();
  remaining("Осталось времени", time, profile.minutes, " мин");
  remaining("Осталось роликов", views, profile.count, "");
  $("show-limit").hidden = !reached;
  $("notice").textContent = locked ? "Защита до 00:00. Смена профиля и лимитов недоступна." :
    blocked ? "Доступ к Shorts закрыт. Обычные видео доступны." :
    reached ? "Дневной лимит исчерпан." :
    profile.count || profile.minutes ? "Лимиты обновятся в 00:00." : "Дневные лимиты отключены.";
}

function show(next) {
  view = next;
  const dashboard = view === "panel" || view === "popup";
  $("start").hidden = view !== "start";
  $("overview").hidden = !dashboard;
  $("prompt").hidden = dashboard || view === "start";
  for (const button of document.querySelectorAll("nav button")) {
    if (button.dataset.go === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (dashboard) overview();
  if (view === "start") {
    example = "normal";
    choose(active < presets.length ? active : 1);
  }
  if (!$("prompt").hidden) {
    for (const id of ["question", "break", "end", "result"]) $(id).hidden = view !== id;
    $("tag").textContent = { question: "Пауза", break: "Перерыв", end: "Итог", result: "Макет" }[view];
    $("again").hidden = view !== "result";
    $("home").hidden = view === "result";
    $("watch").hidden = view !== "question";
    selectAnswer(null);
    const { time, views, profile, reached } = stats();
    $("end-time").textContent = (reached ? time : profile.minutes || 30) + " мин";
    $("end-views").textContent = reached ? views : profile.count || 24;
    $("end-reason").textContent = (reached && profile.count && views >= profile.count ?
      "Все доступные ролики просмотрены." : "Время просмотра закончилось.") + " Лимит обновится в 00:00.";
  }
}

function selectAnswer(answer) {
  for (const button of $("answers").children) button.setAttribute("aria-pressed", String(button === answer));
  $("watch").disabled = !answer;
}

$("theme").onchange = () => SKUI.theme($("theme").value);
for (const button of document.querySelectorAll("[data-go]")) button.onclick = () => show(button.dataset.go);
$("start-next").onclick = () => show("panel");
$("create").onclick = () => {
  profiles.push({ name: "Мой профиль", minutes: 0, count: 0 });
  choose(profiles.length - 1);
  show("panel");
  $("name").select();
};
$("profile").onchange = () => {
  choose(Number($("profile").value));
  overview();
};
$("state").onchange = () => {
  example = $("state").value;
  if (example === "locked") choose(3);
  if (example === "limit" && !profiles[active].minutes && !profiles[active].count) choose(2);
  overview();
};
$("limits").onsubmit = event => {
  event.preventDefault();
  if (example === "locked") return;
  const minutes = $("minutes").valueAsNumber, count = $("count").valueAsNumber;
  const name = $("name").value.trim();
  if (!name) {
    $("feedback").textContent = "Введи название профиля.";
    return;
  }
  if ((minutes > 1440 || count > 1000) && !confirm("Значение выше рекомендуемого. Всё равно сохранить?")) return;
  const draft = { name, minutes, count };
  if (active < presets.length) {
    profiles.push({ ...draft, name: name + " · Копия" });
    choose(profiles.length - 1);
  } else profiles[active] = draft;
  example = "normal";
  overview();
  $("feedback").textContent = "Сохранено в макете. Остатки обновлены.";
};
for (const button of $("answers").children) button.onclick = () => selectAnswer(button);
function finish(text) {
  $("result-title").textContent = text;
  show("result");
}
$("home").onclick = () => finish("Возврат на главную YouTube");
$("watch").onclick = () => finish("Просмотр разрешён");
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && view === "question") $("home").click();
});
SKUI.theme($("theme").value);
show("start");
