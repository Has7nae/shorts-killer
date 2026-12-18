"use strict";
const $ = id => document.getElementById(id);
const modes = [...document.querySelectorAll("[data-mode]")];
let state, busy = false, expanded = false;

function message(text = "") { $("status").textContent = text; }
async function rpc(type, payload = {}) {
  const r = await chrome.runtime.sendMessage({ type, ...payload });
  if (!r?.ok) throw new Error(r?.error || "Нет связи с расширением");
  return r;
}
function chart(today) {
  const nodes = [];
  let sum = 0;
  const days = Array.from({ length: 7 }, (_, i) => SK.offset(today, i - 6));
  const values = days.map(day => SK.total(state.days[day], "ms"));
  const peak = Math.max(1, ...values);
  for (const [i, day] of days.entries()) {
    sum += values[i];
    const date = new Date(day + "T12:00:00");
    const btn = document.createElement("button");
    const bar = document.createElement("i");
    bar.style.height = Math.max(3, Math.round(47 * values[i] / peak)) + "px";
    if (!state.days[day]) bar.style.opacity = ".28";
    const measured = state.days[day] ? SK.duration(values[i]) : "нет записей";
    btn.title = date.toLocaleDateString("ru-RU") + " · " + measured;
    btn.setAttribute("aria-label", btn.title);
    btn.append(bar, date.toLocaleDateString("ru-RU", { weekday: "short" }));
    nodes.push(btn);
  }
  $("chart").replaceChildren(...nodes);
  $("week").textContent = SK.duration(sum);
}
function render() {
  const today = SK.dateKey(), row = state.days[today], c = state.config;
  $("duration").textContent = SK.duration(SK.total(row, "ms"));
  $("day").textContent = new Date().toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
  $("attempts").textContent = SK.total(row, "attempts") + (state.legacy[today]?.attempts || 0);
  $("grants").textContent = SK.used(state, today);
  $("blocks").textContent = SK.total(row, "blocks");
  $("limitInfo").textContent = state.locked ? "Лимит до 00:00" :
    c.mode === "soft" && c.dailyLimit ? "Разрешено " + SK.used(state, today) + " из " + c.dailyLimit : "";
  for (const b of modes) {
    b.setAttribute("aria-pressed", String(b.dataset.mode === c.mode));
    b.disabled = !!state.locked && b.dataset.mode === "observe";
  }
  $("description").textContent = {
    observe: "Только замер времени в активной вкладке. Паузы, лимит и скрытие карточек отключены.",
    soft: "Пауза " + c.timerSeconds + " с перед роликом. Реши, стоит ли продолжать. Время на паузе не учитывается.",
    hard: "При открытии Shorts сразу возвращает на главную YouTube. Обычные видео доступны."
  }[c.mode];
  chart(today);
}
async function refresh(fields = false) {
  const r = await rpc("read");
  state = r.state;
  if (fields) {
    const c = state.config;
    $("timer").value = c.timerSeconds;
    $("limit").value = c.dailyLimit;
    $("strict").checked = c.strictLimit;
    $("hide").checked = c.hideShortsEverywhere;
    $("strict").disabled = $("limit").disabled = !!state.locked;
    $("token").value = r.telegram?.botToken || "";
    $("chat").value = r.telegram?.chatId || "";
  }
  render();
}
function screen(open) {
  expanded = open;
  $("settings").hidden = $("back").hidden = !open;
  $("dashboard").hidden = $("options").hidden = open;
  $("title").textContent = open ? "Настройки" : "Shorts Killer";
}
async function run(task) {
  if (busy) return;
  busy = true;
  message();
  try { await task(); } catch (e) { message(e.message); }
  finally { busy = false; }
}
const credentials = () => ({ botToken: $("token").value.trim(), chatId: $("chat").value.trim() });
$("options").onclick = () => run(async () => { await refresh(true); screen(true); });
$("back").onclick = () => run(async () => { screen(false); await refresh(); });
for (const b of modes) b.onclick = () => run(async () => {
  state = (await rpc("save", { patch: { mode: b.dataset.mode } })).state;
  render();
});
$("settings").onsubmit = e => {
  e.preventDefault();
  run(async () => {
    const patch = {
      dailyLimit: $("limit").valueAsNumber, timerSeconds: $("timer").valueAsNumber,
      strictLimit: $("strict").checked, hideShortsEverywhere: $("hide").checked
    };
    state = (await rpc("save", { patch, telegram: credentials() })).state;
    render();
    screen(false);
  });
};
$("export").onclick = () => run(async () => {
  await refresh();
  if (!Object.keys(state.days).length) return message("Пока нет записей о Shorts.");
  const a = document.createElement("a");
  a.download = "shorts-killer-" + SK.dateKey() + ".csv";
  a.href = URL.createObjectURL(new Blob([SK.csv(state)], { type: "text/csv;charset=utf-8" }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
$("report").onclick = () => run(async () => {
  const { botToken, chatId } = credentials();
  if (!/^\d+:[\w-]+$/.test(botToken) || !chatId) return message("Проверь токен бота и Chat ID.");
  await refresh();
  const day = SK.dateKey(), row = state.days[day];
  const text = ["Shorts Killer · " + day, "Время воспроизведения — " + SK.duration(SK.total(row, "ms")),
    "Открытия — " + $("attempts").textContent, "Разрешено — " + SK.used(state, day),
    "Блокировки — " + SK.total(row, "blocks"), "Текущий режим — " + SK.labels[state.config.mode]].join("\n");
  message("Отправка…");
  try {
    const res = await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }), signal: AbortSignal.timeout(10000)
    });
    if (!res.ok || !(await res.json()).ok) throw new Error();
    message("Отчёт отправлен");
  } catch { message("Не удалось отправить. Проверь подключение, токен и Chat ID."); }
});
run(() => refresh());
setInterval(() => {
  if (!busy && !expanded && !document.hidden && !document.activeElement?.closest("#chart")) {
    run(() => refresh());
  }
}, 5000);
