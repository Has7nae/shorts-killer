"use strict";
const $ = id => document.getElementById(id);
const panel = location.search === "?panel=1";
let state, busy = false, currentScreen = "dashboard";
let initialized = false;

function message(text = "") { $("status").textContent = text; }
async function rpc(type, payload = {}) {
  const r = await chrome.runtime.sendMessage({ type, ...payload });
  if (!r?.ok) throw new Error(r?.error || "Нет связи с расширением");
  return r;
}
function chart(today) {
  const week = SKAnalytics.week(state, today);
  const days = week.days.map(row => {
    const date = new Date(row.date + "T12:00:00");
    const missing = row.status === "missing";
    return {
      value: row.ms, missing, label: date.toLocaleDateString("ru-RU", { weekday: "short" }),
      title: date.toLocaleDateString("ru-RU") + " · " + (missing ? "нет записей" : SK.duration(row.ms))
    };
  });
  SKUI.chart($("chart"), days, $("chart-note"));
  $("week").textContent = SK.duration(week.ms);
}
function render() {
  const today = SK.dateKey(), row = SKAnalytics.day(state, today), c = state.config;
  SKUI.theme(currentScreen === "settings" ? $("theme").value : c.theme);
  $("duration").textContent = SK.duration(row.ms);
  $("day").textContent = new Date().toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
  $("attempts").textContent = row.attempts;
  $("views").textContent = row.views;
  $("blocks").textContent = row.blocks;
  $("limitInfo").textContent = c.mode === "soft" ? SKUI.remainingText(SK.remaining(state, today)) : "";
  const prior = row.priorGrants;
  $("prior-grants").hidden = !prior;
  $("prior-grants").textContent = "Прежние разрешения за сегодня — " + prior;
  const lock = SK.protectionText(SK.protection(state));
  const lockChanged = $("protection-info").textContent !== lock;
  $("protection-info").textContent = lock;
  $("protection-info").hidden = !lock;
  renderActiveProfile(!!lock);
  if (lockChanged && currentScreen === "profiles-screen") renderProfileList();
  $("description").textContent = {
    observe: "Только замер времени в активной вкладке. Паузы, лимит и скрытие карточек отключены.",
    soft: c.timerSeconds ? "Пауза " + c.timerSeconds + " с перед роликом." :
      c.question === "off" ? "Просмотр начинается сразу. Настроенные лимиты и перерывы действуют." :
        "Перед просмотром появится вопрос.",
    hard: "При открытии Shorts сразу возвращает на главную YouTube. Обычные видео доступны."
  }[c.mode];
  chart(today);
  if (currentScreen === "analytics") renderAnalytics();
  if (currentScreen === "data") renderData();
}
async function refresh(fields = false) {
  const r = await rpc("read");
  if (!Array.isArray(r.state?.profiles)) {
    throw new Error("Перезагрузи Shorts Killer на странице расширений, затем открой его снова.");
  }
  state = r.state;
  if (fields) {
    const c = state.config;
    $("theme").value = c.theme || "system";
    $("token").value = r.telegram?.botToken || "";
    $("chat").value = r.telegram?.chatId || "";
    const telegram = SKEvents.telegram(r.telegram);
    $("telegram-enabled").checked = telegram.enabled;
    $("telegram-weekly").checked = telegram.weekly;
    for (const [key, value] of Object.entries(SKEvents.settings(r.notificationSettings))) {
      noticeFields[key].value = value;
    }
    updateTelegramFields();
    await updateNoticePermission();
  }
  $("weekly-status").textContent = r.telegram?.weekly && r.delivery?.telegramStatus === "failed" ?
    "Последняя недельная отправка не удалась. Сводку можно отправить вручную." : "";
  render();
  if (currentScreen === "data") await updateDataInfo();
  if (!initialized) {
    initialized = true;
    screen(state.activeProfileId ? "dashboard" : "profiles-screen");
  }
}
function screen(next) {
  if (currentScreen === "data" && next !== "data") cancelBackup();
  currentScreen = next;
  SKUI.theme(next === "settings" ? $("theme").value : state.config.theme);
  for (const id of ["dashboard", "settings", "profiles-screen", "profile-editor", "analytics", "data"]) $(id).hidden = next !== id;
  $("options").hidden = panel || next !== "dashboard";
  $("back").hidden = next === "dashboard" || (next === "profiles-screen" && !state.activeProfileId);
  $("title").textContent = next === "settings" ? "Настройки" : "Shorts Killer";
  if (next === "profiles-screen") renderProfileList();
  if (panel) {
    for (const button of $("panel-nav").querySelectorAll("button")) {
      button.setAttribute("aria-current", button.dataset.screen === next ||
        (next === "profile-editor" && button.dataset.screen === "profiles-screen") ? "page" : "false");
    }
    if (next === "analytics") renderAnalytics();
    if (next === "data") {
      $("retention-days").value = state.retentionDays ?? "";
      renderData();
      updateDataInfo().catch(error => message(error.message));
    }
  }
}
async function run(task, clear = true) {
  if (busy) return;
  busy = true;
  if (clear) message();
  try { await task(); } catch (e) { message(e.message); }
  finally { busy = false; }
}
const noticeFields = Object.fromEntries(Object.entries(SKEvents.labels).map(([key, title]) => {
  const label = document.createElement("label");
  const field = document.createElement("select");
  field.className = "sk-field";
  field.append(new Option("Выключено", "off"), new Option("На YouTube", "site"),
    new Option("Системное", "system"));
  label.append(title, field);
  $("notice-settings").append(label);
  field.onchange = updateNoticePermission;
  return [key, field];
}));
async function updateNoticePermission() {
  const requested = Object.values(noticeFields).some(field => field.value === "system");
  const allowed = requested && await chrome.permissions.contains({ permissions: ["notifications"] });
  const waiting = requested && !allowed;
  $("allow-notices").hidden = !waiting;
  const denied = allowed && await chrome.notifications?.getPermissionLevel() === "denied";
  $("notice-permission").textContent = waiting ? "Системные уведомления требуют разрешения браузера." :
    denied ? "Системные уведомления заблокированы в браузере или ОС." : "";
}
$("allow-notices").onclick = async () => {
  try { await chrome.permissions.request({ permissions: ["notifications"] }); }
  catch { message("Браузер не выдал разрешение на системные уведомления."); }
  finally { await updateNoticePermission(); }
};
function updateTelegramFields() {
  $("telegram-weekly").disabled = !$("telegram-enabled").checked;
  $("report").disabled = !$("telegram-enabled").checked;
}
$("telegram-enabled").onchange = updateTelegramFields;
const credentials = () => ({
  botToken: $("token").value.trim(), chatId: $("chat").value.trim(),
  enabled: $("telegram-enabled").checked, weekly: $("telegram-weekly").checked
});
$("theme").onchange = () => SKUI.theme($("theme").value);
$("options").onclick = () => run(async () => { await refresh(true); screen("settings"); });
$("back").onclick = () => run(async () => {
  screen(currentScreen === "profile-editor" ? "profiles-screen" : "dashboard");
  await refresh();
  if (currentScreen === "profiles-screen") renderProfileList();
});
$("settings").onsubmit = e => {
  e.preventDefault();
  run(async () => {
    const patch = { theme: $("theme").value };
    const notificationSettings = Object.fromEntries(Object.entries(noticeFields).map(([key, field]) => [key, field.value]));
    state = (await rpc("save", { patch, telegram: credentials(), notificationSettings })).state;
    render();
    screen("dashboard");
  });
};
$("export").onclick = () => run(async () => {
  await refresh();
  const from = $("export-from").value;
  const to = $("export-to").value;
  const report = SKAnalytics.report(state, from || to ? { from, to } : { all: true });
  if (!report.days.length) return message("За выбранный период нет записей о Shorts.");
  const a = document.createElement("a");
  a.download = "shorts-killer-" + (from ? from + "_" + to : SK.dateKey()) + ".csv";
  a.href = URL.createObjectURL(new Blob([SKAnalytics.csv(report)], { type: "text/csv;charset=utf-8" }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
$("report").onclick = () => run(async () => {
  message("Отправка…");
  await rpc("sendReport", { period: $("report-period").value });
  message("Отчёт отправлен");
});
$("delete-telegram").onclick = () => run(async () => {
  state = (await rpc("save", { telegram: { enabled: false, botToken: "", chatId: "", weekly: false } })).state;
  $("token").value = "";
  $("chat").value = "";
  $("telegram-enabled").checked = false;
  $("telegram-weekly").checked = false;
  $("weekly-status").textContent = "";
  updateTelegramFields();
  render();
  message("Реквизиты удалены.");
});
setInterval(() => {
  if (!busy && !document.hidden && !document.activeElement?.closest(".sk-chart,#calendar-days")) {
    run(() => refresh(), false);
  }
}, 5000);
