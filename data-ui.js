"use strict";

let pendingBackup;

function renderData() {
  const locked = !!SK.protection(state);
  for (const id of ["retention-fields", "history-fields", "backup-file", "backup-restore", "reset-settings"]) {
    $(id).disabled = locked;
  }
  $("retention-current").textContent = state.retentionDays === null ? "Хранение без срока." :
    "Текущий срок хранения · " + state.retentionDays + " дн.";
}

async function updateDataInfo() {
  const { bytes, quota } = await rpc("dataInfo");
  const format = new Intl.NumberFormat("ru-RU");
  const used = format.format(bytes) + " байт";
  $("data-usage").textContent = "Занято " + used + (quota ? " из " + format.format(quota) + " байт." : ".");
}

function cancelBackup() {
  pendingBackup = undefined;
  $("backup-file").value = "";
  $("backup-confirmation").hidden = true;
}

async function changeData(type, payload, feedback) {
  state = (await rpc(type, payload)).state;
  render();
  $("retention-days").value = state.retentionDays ?? "";
  await updateDataInfo().catch(() => { $("data-usage").textContent = "Не удалось обновить объём хранилища."; });
  message(feedback);
}

$("backup-download").onclick = () => run(async () => {
  const { text } = await rpc("createBackup");
  const link = document.createElement("a");
  link.download = "shorts-killer-backup-" + SK.dateKey() + ".json";
  link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
});
$("backup-file").onchange = () => {
  const file = $("backup-file").files[0];
  cancelBackup();
  if (!file) return;
  run(async () => {
    if (file.size > 12 * 1024 * 1024) throw new Error("Выбери файл копии размером до 12 МБ.");
    let text;
    try { text = await file.text(); }
    catch { throw new Error("Не удалось прочитать файл копии."); }
    const { profiles, days } = await rpc("inspectBackup", { text });
    pendingBackup = text;
    $("backup-summary").textContent = "Собственных профилей — " + profiles + " · дат в журнале — " + days;
    $("backup-confirmation").hidden = false;
  });
};
$("backup-cancel").onclick = cancelBackup;
$("backup-restore").onclick = () => run(async () => {
  if (pendingBackup === undefined) return;
  await changeData("restoreBackup", { confirmed: true, text: pendingBackup }, "Резервная копия восстановлена.");
  cancelBackup();
});
$("retention-form").onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const value = $("retention-days").value;
    const days = value ? Number(value) : null;
    if (days !== null && (state.retentionDays === null || days < state.retentionDays) &&
        !confirm("Удалить записи старше нового срока хранения?")) return;
    await changeData("setRetention", { days }, "Срок хранения сохранён.");
  });
};
$("history-form").onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const range = { from: $("clear-from").value, to: $("clear-to").value };
    SK.historyFilter(range);
    if (confirm("Удалить историю за выбранный период?")) {
      await changeData("clearHistory", { range }, "История за период удалена.");
    }
  });
};
$("clear-all").onclick = () => run(async () => {
  if (confirm("Удалить всю историю просмотров?")) {
    await changeData("clearHistory", { range: { all: true } }, "История удалена.");
  }
});
$("reset-settings").onclick = () => run(async () => {
  if (confirm("Сбросить настройки и удалить собственные профили и реквизиты Telegram? История просмотров сохранится.")) {
    await changeData("resetSettings", { confirmed: true }, "Настройки сброшены.");
    cancelBackup();
  }
});
