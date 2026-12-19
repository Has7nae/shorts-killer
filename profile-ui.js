"use strict";

function renderActiveProfile(locked) {
  const selector = $("active-profile");
  const profiles = SKProfiles.list(state);
  if (selector.options.length !== profiles.length ||
      profiles.some(({ id, name }, i) => selector.options[i]?.value !== id || selector.options[i].text !== name)) {
    selector.replaceChildren(...profiles.map(({ id, name }) => new Option(name, id)));
  }
  selector.value = state.activeProfileId ?? "";
  selector.disabled = locked;
  const activeProtected = locked && editedId === state.activeProfileId;
  $("save-profile").disabled = activeProtected;
  $("confirm-values").disabled = activeProtected;
}

function profileButton(label, action, disabled = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "sk-button";
  button.textContent = label;
  button.disabled = disabled;
  button.onclick = action;
  return button;
}

function selectProfile(id) {
  return run(async () => {
    try {
      state = (await rpc("selectProfile", { id })).state;
      screen("dashboard");
    } finally { render(); }
  });
}

function renderProfileList() {
  const locked = !!SK.protection(state);
  $("profiles-title").textContent = state.activeProfileId ? "Профили" : "Выбери профиль";
  $("profiles-hint").textContent = locked ? "Можно создавать и редактировать другие профили." :
    "Можно выбрать готовый профиль, настроить его копию или создать свой.";
  $("profile-list").replaceChildren(...SKProfiles.list(state).map(profile => {
    const card = document.createElement("article");
    card.className = "sk-card profile-item";
    const title = document.createElement("h3");
    title.textContent = profile.name;
    const hint = document.createElement("p");
    const active = profile.id === state.activeProfileId;
    hint.textContent = active ? "Активный профиль" : profile.summary || "Свой профиль";
    if (!active && profile.settings.lockHours) hint.textContent += " · Фиксация при выборе, ч — " + profile.settings.lockHours;
    const actions = document.createElement("div");
    actions.className = "profile-actions";
    actions.append(
      profileButton("Выбрать", () => selectProfile(profile.id), active || locked),
      profileButton(profile.preset ? "Настроить копию" : "Редактировать",
        () => editProfile(profile), !profile.preset && active && locked)
    );
    if (!profile.preset) actions.append(profileButton("Удалить", () => run(async () => {
      const ending = active ? " Расширение перейдёт в «Наблюдение»." : "";
      if (!confirm("Удалить профиль «" + profile.name + "»?" + ending)) return;
      state = (await rpc("deleteProfile", { id: profile.id })).state;
      render();
      renderProfileList();
    }), active && locked));
    card.append(title, hint, actions);
    return card;
  }));
}

const fields = {};
function addField(parent, label, input) {
  const wrapper = document.createElement("label");
  wrapper.className = "profile-field";
  wrapper.append(label, input);
  $(parent).append(wrapper);
}
for (const [key, label, max] of SKProfiles.numbers) {
  const input = document.createElement("input");
  input.type = "number";
  input.className = "sk-field";
  input.min = key === "lockHours" ? 1 : 0;
  input.step = 1;
  input.required = true;
  input.title = (key === "lockHours" ? "" : "0 выключает параметр. ") + "Рекомендуется от 1 до " + max;
  fields[key] = input;
  addField(key === "lockHours" ? "profile-fixed-fields" : "profile-current-fields",
    label, input);
}
for (const [key, label] of SKProfiles.toggles) {
  if (key === "strictLimit") continue;
  const input = document.createElement("input");
  input.type = "checkbox";
  fields[key] = input;
  addField("profile-current-fields", label, input);
}
const question = document.createElement("select");
question.id = "profile-question";
question.className = "sk-field";
question.append(...Object.entries(SKProfiles.questions).map(([id, label]) => new Option(label, id)));
addField("profile-current-fields", "Вопрос перед просмотром", question);

let editedId;
let pendingProfile;
function renderProtectionFields() {
  const level = $("profile-protection").value;
  $("profile-fixed-fields").hidden = level !== "fixed";
  fields.lockHours.disabled = level !== "fixed";
  $("profile-protection-hint").textContent = {
    normal: "Настройки доступны в любое время.",
    strict: "После исчерпания дневного лимита профиль защищён до полуночи.",
    fixed: "Срок начинается сразу при выборе профиля или сохранении активного профиля."
  }[level];
}
$("profile-protection").onchange = renderProtectionFields;

function editProfile(profile) {
  editedId = profile?.preset ? undefined : profile?.id;
  $("profile-name").value = profile?.preset ? profile.name + " · Копия" : profile?.name ?? "Мой профиль";
  const config = profile?.settings ?? SKProfiles.base;
  $("profile-mode").value = config.mode;
  question.value = config.question;
  $("profile-protection").value = config.lockHours ? "fixed" : config.strictLimit ? "strict" : "normal";
  loadRules(config);
  for (const [key, field] of Object.entries(fields)) {
    if (field.type === "checkbox") field.checked = config[key];
    else field.value = key === "lockHours" ? config[key] || 1 : config[key] ?? 0;
  }
  renderProtectionFields();
  renderActiveProfile(!!SK.protection(state));
  $("profile-confirm").hidden = true;
  screen("profile-editor");
  $("profile-name").select();
}

async function saveProfile(payload) {
  state = (await rpc("saveProfile", payload)).state;
  screen(payload.activate ? "dashboard" : "profiles-screen");
  render();
}

$("manage-profiles").onclick = () => run(async () => { await refresh(); screen("profiles-screen"); });
$("active-profile").onchange = event => selectProfile(event.target.value);
$("new-profile").onclick = () => editProfile();
$("profile-editor").onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const settings = { ...readRules(), mode: $("profile-mode").value, question: question.value };
    for (const [key, field] of Object.entries(fields)) {
      settings[key] = field.type === "checkbox" ? field.checked : field.valueAsNumber;
    }
    const level = $("profile-protection").value;
    settings.strictLimit = level === "strict";
    if (level !== "fixed") settings.lockHours = 0;
    const payload = {
      ...(editedId ? { id: editedId } : {}), name: $("profile-name").value,
      activate: !state.activeProfileId, settings
    };
    const exceeded = SKProfiles.exceeded(settings);
    if (!exceeded.length) return saveProfile(payload);
    pendingProfile = payload;
    $("profile-warnings").replaceChildren(...exceeded.map(([label, value, max]) => {
      const item = document.createElement("li");
      item.textContent = label + " — " + value + ", рекомендуется до " + max;
      return item;
    }));
    $("profile-confirm").hidden = false;
    $("change-values").focus();
  });
};
$("profile-editor").oninput = () => { $("profile-confirm").hidden = true; };
$("change-values").onclick = () => {
  $("profile-confirm").hidden = true;
  $("profile-name").focus();
};
$("confirm-values").onclick = () => run(async () => {
  await saveProfile({ ...pendingProfile, confirmed: true });
});
