const weekdays = [["Пн", 1], ["Вт", 2], ["Ср", 3], ["Чт", 4], ["Пт", 5], ["Сб", 6], ["Вс", 0]];
const timeLabel = minutes => String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
const minutesOf = value => value ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) : NaN;

function inputOf(type, value) {
  const input = document.createElement("input");
  input.type = type;
  input.className = "sk-field";
  if (type === "checkbox") input.checked = value;
  else input.value = value;
  return input;
}

function labeled(parent, text, input) {
  const label = document.createElement("label");
  label.className = "profile-field";
  label.append(text, input);
  parent.append(label);
}

const scheduleRows = new Map();
function scheduleRow(rule = { days: [1, 2, 3, 4, 5], start: 1080, end: 1200 }) {
  const box = document.createElement("fieldset");
  box.className = "rule-fields";
  const legend = document.createElement("legend");
  legend.textContent = "Интервал";
  box.append(legend);
  const days = document.createElement("div");
  days.className = "rule-days";
  const checks = weekdays.map(([label, day]) => {
    const field = inputOf("checkbox", rule.days.includes(day));
    labeled(days, label, field);
    return [day, field];
  });
  box.append(days);
  const full = inputOf("checkbox", rule.start === 0 && rule.end === 1440);
  const start = inputOf("time", timeLabel(rule.start));
  const end = inputOf("time", timeLabel(rule.end % 1440));
  labeled(box, "Весь день", full);
  labeled(box, "Начало", start);
  labeled(box, "Окончание", end);
  full.onchange = () => { start.disabled = end.disabled = full.checked; };
  full.onchange();
  box.append(profileButton("Удалить интервал", () => {
    scheduleRows.delete(box);
    box.remove();
    $("profile-confirm").hidden = true;
  }));
  scheduleRows.set(box, () => ({
    days: checks.filter(([, field]) => field.checked).map(([day]) => day),
    start: full.checked ? 0 : minutesOf(start.value),
    end: full.checked ? 1440 : minutesOf(end.value)
  }));
  $("schedule-rules").append(box);
}

const goalsFields = {};
for (const [key, title] of [["minutes", "Минуты в день"], ["count", "Ролики в день"]]) {
  const box = document.createElement("fieldset");
  box.className = "rule-fields";
  const legend = document.createElement("legend");
  legend.textContent = title;
  box.append(legend);
  const enabled = inputOf("checkbox", false);
  labeled(box, "Включить цель", enabled);
  const fields = { enabled };
  const details = document.createElement("div");
  box.append(details);
  for (const [field, label, type, min] of [
    ["start", "Начальный лимит", "number", 1], ["target", "Целевой лимит", "number", 0],
    ["days", "Срок, дней", "number", 1], ["startDate", "Дата начала", "date"]
  ]) {
    const input = inputOf(type, "");
    if (type === "number") input.min = min;
    fields[field] = input;
    labeled(details, label, input);
  }
  enabled.onchange = () => {
    details.hidden = !enabled.checked;
    for (const field of Object.values(fields)) {
      if (field !== enabled) field.disabled = !enabled.checked;
    }
  };
  goalsFields[key] = fields;
  $("goal-fields").append(box);
}

function loadRules(config) {
  const enabled = !!config.scheduleEnabled && !!config.schedule?.length;
  $("schedule-enabled").checked = enabled;
  $("schedule-fields").hidden = !enabled;
  $("schedule-mode").value = config.scheduleMode || "block";
  $("schedule-rules").replaceChildren();
  scheduleRows.clear();
  for (const rule of config.schedule ?? []) scheduleRow(rule);
  for (const [key, fields] of Object.entries(goalsFields)) {
    const start = config[key === "minutes" ? "dailyMinutes" : "dailyLimit"] || 30;
    const goal = config.goals?.[key] ?? { enabled: false, start, target: Math.min(start, 5), days: 30, startDate: SK.dateKey() };
    fields.enabled.checked = goal.enabled;
    for (const key of ["start", "target", "days", "startDate"]) fields[key].value = goal[key];
    fields.enabled.onchange();
  }
}

function readRules() {
  const goals = {};
  for (const [key, fields] of Object.entries(goalsFields)) {
    goals[key] = {
      enabled: fields.enabled.checked, start: fields.start.valueAsNumber, target: fields.target.valueAsNumber,
      days: fields.days.valueAsNumber, startDate: fields.startDate.value
    };
  }
  return {
    scheduleEnabled: $("schedule-enabled").checked, scheduleMode: $("schedule-mode").value,
    schedule: [...scheduleRows.values()].map(read => read()), goals
  };
}

$("schedule-enabled").onchange = () => {
  $("schedule-fields").hidden = !$("schedule-enabled").checked;
  if ($("schedule-enabled").checked && !scheduleRows.size) scheduleRow();
};
$("schedule-add").onclick = () => scheduleRow();
