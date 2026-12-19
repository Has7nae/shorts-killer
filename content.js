(() => {
  "use strict";
  const questions = [
    "Ты открыл Shorts специально или по привычке?",
    "Сколько времени ты готов потратить на ленту?",
    "Что ты собирался сделать, когда открыл YouTube?",
    "После этого ролика ты сможешь остановиться?"
  ];
  let config, id, gate, generation = 0, pending = false, started = false;
  let previous, run, pausedByUs, opening, lastMedia, schedule, goalDay;
  const route = () => SK.shortId(location.pathname);
  const send = async (type, extra = {}) => {
    const reply = await chrome.runtime.sendMessage({ type, dataRevision: config?.dataRevision, ...extra });
    if (!reply?.ok) throw new Error(reply?.error || "Нет связи с расширением");
    return reply;
  };
  function activeVideo() {
    const current = document.querySelector("ytd-reel-video-renderer[is-active] video, ytd-reel-video-renderer[active] video");
    if (current) return current;
    let best, area = 0;
    for (const v of document.querySelectorAll("video")) {
      const r = v.getBoundingClientRect();
      const visible = (Math.min(innerWidth, r.right) - Math.max(0, r.left)) *
        Math.max(0, Math.min(innerHeight, r.bottom) - Math.max(0, r.top));
      if (visible > area) { best = v; area = visible; }
    }
    return best;
  }
  function flush() {
    if (run) {
      const currentOpening = opening;
      const { profileId, opening: openingKey, dataRevision } = run;
      send("time", run).then(result => {
        if (opening !== currentOpening || opening.key !== openingKey ||
            config.profileId !== profileId || config.dataRevision !== dataRevision || route() !== id) return;
        if (result.action === "retry") applyConfig(result.config);
        if (result.action === "block") checkAccess(true);
        if (result.action === "counted") opening.finish = result.finish;
      }).catch(logError);
    }
    run = null;
  }
  function stopClock() {
    previous = null;
    flush();
  }
  // Sample only advancing media. Ignore stalls, hidden tabs, suspended timers and seeks.
  function sample(endingVideo) {
    if (!opening || route() !== id || pending || gate || !document.hasFocus() || document.hidden) return stopClock();
    const v = activeVideo();
    if (!v || (endingVideo ? v !== endingVideo : v.paused || v.ended) ||
        v.seeking || v.readyState < 2) return stopClock();
    const now = Date.now();
    const steady = performance.now();
    const elapsed = now - previous?.at;
    const elapsedSteady = steady - previous?.steady;
    let advance = v.currentTime - previous?.position;
    const maxAdvance = elapsedSteady * v.playbackRate / 1000 + 0.12;
    // У короткого ролика позиция может вернуться к началу между двумя замерами.
    if (advance < 0 && atReplay(v)) {
      if (finishPlayback()) return;
      advance += v.duration;
    }
    if (previous?.video === v && elapsed > 0 && elapsedSteady > 0 && elapsedSteady < 1250 &&
        Math.abs(elapsed - elapsedSteady) < 100 && advance > 0 && advance <= maxAdvance) {
      run ??= { start: previous.at, mode: config.mode, profileId: config.profileId,
        dataRevision: config.dataRevision, opening: opening.key, viewKey: opening.viewKey };
      run.end = now;
      const viewedAt = SK.progress(opening, previous.at, now);
      if (viewedAt !== undefined) run.viewedAt = viewedAt;
      if (viewedAt !== undefined && config.mode === "soft" &&
          (config.dailyLimit || config.goals?.count?.enabled || (config.breakAfterCount && config.breakMinutes))) {
        opening.finish = true; // Очередь ещё проверяет последнее место.
      }
      const timeBound = config.mode === "soft" && (config.dailyMinutes || config.goals?.minutes?.enabled ||
        (config.breakMinutes && config.breakAfterMinutes));
      if (viewedAt !== undefined || run.end - run.start >= (timeBound ? 400 : 4000)) flush();
    } else flush();
    previous = { video: v, position: v.currentTime, at: now, steady };
    lastMedia = previous;
  }
  function atReplay(video) {
    return lastMedia?.video === video && Number.isFinite(video.duration) &&
      video.currentTime < video.duration / 2 && video.currentTime <= 0.6 &&
      lastMedia.position >= Math.max(video.duration / 2, video.duration - 0.7);
  }
  function finishPlayback() {
    if (!opening?.finish || pending || gate || route() !== id) return false;
    stopClock();
    send("boundary", { opening: opening.key }).catch(logError);
    opening.key = crypto.randomUUID();
    opening.finish = false;
    lastMedia = null;
    checkAccess();
    return true;
  }
  function pauseBehindGate() {
    if (!id || !route() || !(pending || gate)) return;
    const v = activeVideo();
    if (v && !v.paused) { pausedByUs = v; v.pause(); }
  }
  function resume() {
    const v = pausedByUs;
    pausedByUs = null;
    if (v && v === activeVideo()) v.play().catch(() => {});
  }
  function closeGate() {
    if (!gate) return;
    clearInterval(gate.timer);
    gate.dialog.close();
    gate.dialog.remove();
    SKUI.theme("system", null);
    gate = null;
  }
  function home() { location.replace(location.origin + "/"); }
  function leave() {
    const currentOpening = opening;
    if (!gate || !currentOpening || currentOpening.leaving) return;
    currentOpening.leaving = true;
    generation++;
    pending = true;
    const report = gate.reason ? Promise.resolve() : send("exit", { viewKey: opening.viewKey }).catch(logError);
    report.finally(() => { if (opening === currentOpening && route() === id) home(); });
  }
  function showGate(result) {
    const { reason, until, used, prompt } = result;
    pending = false;
    stopClock();
    if (prompt && gate?.prompt?.question === prompt.question &&
        gate.prompt.timerSeconds === prompt.timerSeconds) return;
    closeGate();
    const dialog = document.createElement("dialog");
    dialog.id = "sk-pause";
    dialog.className = "sk-dialog";
    SKUI.theme(config.theme, dialog);
    function el(name, text) {
      const node = document.createElement(name);
      node.textContent = text;
      dialog.append(node);
      return node;
    }
    const header = el("div", "");
    header.className = "sk-row";
    const brand = document.createElement("span");
    brand.className = "sk-brand";
    const mark = document.createElement("span");
    mark.className = "sk-mark";
    brand.append(mark, "Shorts Killer");
    const tag = document.createElement("span");
    tag.className = "sk-tag";
    tag.textContent = reason === "schedule" ? "Расписание" : reason === "break" ? "Перерыв" : reason ? "Итог дня" : "Пауза";
    header.append(brand, tag);
    const question = prompt?.question;
    const heading = question === "reflect" ? questions[Math.floor(Math.random() * questions.length)] :
      question === "choice" || question === "text" ? "Зачем ты открыл Shorts?" : "Пауза перед просмотром";
    const title = el("h2", reason === "schedule" ? "Shorts недоступны по расписанию" :
      reason === "break" ? "Время передохнуть" :
      reason ? "Дневной лимит исчерпан" : heading);
    title.id = "sk-question";
    dialog.setAttribute("aria-labelledby", title.id);
    if (reason === "schedule") el("p", until ?
      "Следующее окно — " + new Date(until).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" }) + "." :
      "В расписании нет ближайшего открытого окна.");
    else if (reason === "break") el("p", "Обычные видео доступны. Вернуться к Shorts можно после перерыва.");
    else if (reason) {
      el("p", reason === "dailyTime" ? "Время просмотра закончилось." : "Все доступные ролики просмотрены.");
      el("p", "Сегодня: " + SK.duration(result.ms) + " · Просмотров: " + result.views + ". Лимит обновится в 00:00.");
      if (result.remaining) el("p", "Осталось · " + SKUI.remainingText(result.remaining));
    } else {
      const limit = SK.daily(config, SK.dateKey()).count;
      if (limit !== null) el("p", "Использовано сегодня " + used + " из " + limit);
    }
    let answer;
    if (!reason && question === "choice") {
      answer = el("select", "");
      answer.setAttribute("aria-label", "Выбери причину просмотра");
      answer.append(new Option("Выбери причину", ""), ...Object.entries(SK.choices)
        .map(([value, label]) => new Option(label, value)));
    } else if (!reason && question === "text") {
      answer = el("input", "");
      answer.type = "text";
      answer.placeholder = "Введи свою цель";
      answer.setAttribute("aria-label", "Причина просмотра");
      answer.autocomplete = "off";
    }
    if (answer) answer.className = "sk-field sk-answer";
    const back = el("button", "На главную YouTube");
    back.className = "sk-button sk-primary";
    back.autofocus = true;
    back.onclick = leave;
    dialog.oncancel = e => { e.preventDefault(); leave(); };
    const allow = el("button", "");
    allow.className = "sk-button";
    const readyAt = performance.now() + (prompt?.timerSeconds ?? 0) * 1000;
    function tick() {
      const left = reason && until == null ? Infinity :
        Math.ceil((reason ? until - Date.now() : readyAt - performance.now()) / 1000);
      allow.disabled = left > 0 || pending || (!!answer && !answer.value.trim());
      allow.textContent = left > 0 ? (reason === "schedule" ? "Доступ по расписанию" :
        reason === "break" ? "Осталось " + SK.duration(left * 1000) :
        reason ? "Доступ после 00:00" : "Продолжить через " + left + " с") :
        reason ? "Проверить доступ" : "Посмотреть ролик";
    }
    gate = { dialog, reason, prompt, timer: setInterval(tick, 200) };
    if (answer) answer.oninput = tick;
    allow.onclick = () => {
      if (!allow.disabled && route() === id) {
        if (reason) checkAccess();
        else request("allow", false, question === "choice" ? answer.value : undefined);
      }
    };
    document.documentElement.append(dialog);
    dialog.showModal();
    pauseBehindGate();
    tick();
  }
  function hideCards() {
    document.documentElement?.toggleAttribute("data-sk-hide",
      !!config?.hideShortsEverywhere && config.mode !== "observe" && !id);
  }
  function logError(e) { console.warn("[Shorts Killer]", e.message); }
  function checkAccess(wasBlocked = !!gate?.reason) {
    if (opening && !opening.leaving) request(opening.admitted ? "continue" : "recheck", wasBlocked);
  }
  async function request(type, wasBlocked = false, choice) {
    const token = ++generation;
    pending = true;
    if (config.mode !== "observe") pauseBehindGate();
    try {
      const response = await send(type, {
        mode: config.mode, profileId: config.profileId, opening: opening?.key, viewKey: opening?.viewKey, wasBlocked, choice
      });
      if (token !== generation || route() !== id) return;
      if (response.action === "retry") {
        if (response.config) return applyConfig(response.config);
        opening.admitted = false;
        return request("recheck");
      }
      config = response.config;
      goalDay = SK.dateKey(new Date(Date.now()));
      schedule = null;
      if (response.action === "block" && response.reason === "hard") { home(); return; }
      pending = false;
      if (response.action === "ask" || response.action === "block") showGate(response);
      else {
        opening.admitted = true;
        closeGate();
        resume();
        sample();
      }
    } catch (e) {
      if (token !== generation) return;
      logError(e);
      if (config.mode === "observe") pending = false;
      else setTimeout(() => {
        if (token === generation && route() === id && chrome.runtime?.id) checkAccess(wasBlocked);
      }, 1000);
    }
  }
  function navigate() {
    if (!started) return;
    const next = route();
    if (id === next) return;
    stopClock();
    if (opening?.finish) send("boundary", { opening: opening.key }).catch(logError);
    generation++;
    pending = false;
    pausedByUs = null;
    closeGate();
    id = next;
    opening = next ? newOpening() : null;
    lastMedia = null;
    hideCards();
    if (id) request("enter");
  }
  function newOpening() {
    const key = crypto.randomUUID();
    return { ms: 0, key, viewKey: key };
  }
  function applyConfig(next) {
    if (!started) { config = next; return; }
    const current = config;
    config = next;
    schedule = null;
    if (gate) SKUI.theme(next.theme, gate.dialog);
    hideCards();
    if (!id) return;
    if (current.dataRevision !== next.dataRevision) {
      run = previous = lastMedia = null;
      opening = newOpening();
      closeGate();
      request("recheck");
      return;
    }
    if (["profileId", "mode", "timerSeconds", "dailyLimit", "dailyMinutes", "question",
      "breakMinutes", "breakAfterMinutes", "breakAfterCount", "scheduleEnabled", "scheduleMode",
      "schedule", "goals"].some(key => JSON.stringify(current[key]) !== JSON.stringify(next[key]))) {
      stopClock();
      opening.admitted = false;
      closeGate();
      request("recheck");
    }
  }
  function checkSchedule() {
    if (!id || !config.scheduleEnabled || config.mode !== "soft") return;
    const now = Date.now();
    const offset = new Date(now).getTimezoneOffset();
    if (!schedule || now < schedule.checkedAt || offset !== schedule.offset ||
        (schedule.next !== null && now >= schedule.next)) {
      schedule = { ...SK.scheduleWindow(config, now), checkedAt: now, offset };
    }
    if (schedule.blocked && !pending && gate?.reason !== "schedule") {
      // На границе расписания обновляем решение, не дожидаясь отчёта плеера.
      stopClock();
      checkAccess();
    }
  }
  function checkGoalDay() {
    if (!id || pending || config.mode !== "soft" ||
        !(config.goals?.minutes?.enabled || config.goals?.count?.enabled)) return;
    const today = SK.dateKey(new Date(Date.now()));
    if (goalDay === today) return;
    goalDay = today;
    stopClock();
    checkAccess();
  }
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg.type === "showNotice" && !document.hidden && document.documentElement) {
      showNotice(msg);
      respond(true);
    }
    if (msg.type === "config") applyConfig(msg.config);
    if (msg.type === "accessChanged" && opening && route() === id && config.mode === "soft") {
      checkAccess();
    }
  });
  let notice;
  function showNotice({ message, theme }) {
    if (!notice?.isConnected) {
      notice = document.createElement("aside");
      notice.className = "sk-site-notice";
      if (typeof notice.showPopover === "function") {
        notice.setAttribute("popover", "manual");
        document.documentElement.append(notice);
        notice.showPopover();
      } else (gate?.dialog || document.documentElement).append(notice);
    }
    notice.dataset.skTheme = theme === "light" || theme === "dark" ? theme :
      matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    const card = document.createElement("div");
    card.className = "sk-card";
    card.setAttribute("role", "status");
    notice.append(card);
    card.textContent = message;
    const container = notice;
    setTimeout(() => {
      card.remove();
      if (!container.childElementCount) container.remove();
    }, 10000);
  }
  document.addEventListener("visibilitychange", () => {
    if (started && !document.hidden) send("noticeCheck").catch(logError);
  });
  document.addEventListener("yt-navigate-finish", navigate);
  window.addEventListener("popstate", navigate);
  window.addEventListener("pageshow", navigate);
  for (const name of ["play", "playing"]) document.addEventListener(name, () => {
    navigate();
    checkSchedule();
    if (gate || (pending && config?.mode !== "observe")) pauseBehindGate();
    else if (!previous) sample();
  }, true);
  document.addEventListener("timeupdate", e => {
    if (!opening?.finish || e.target !== activeVideo()) return;
    if (atReplay(e.target) && finishPlayback()) return;
    lastMedia = { video: e.target, position: e.target.currentTime };
  }, true);
  for (const name of ["pause", "waiting", "seeking", "ended"]) {
    document.addEventListener(name, e => {
      if (name === "seeking" && atReplay(e.target) && finishPlayback()) return;
      if (previous?.video === e.target) {
        if (name === "pause" || name === "ended") sample(e.target);
        stopClock();
      }
      if (name === "ended" && e.target === activeVideo()) finishPlayback();
    }, true);
  }
  document.addEventListener("visibilitychange", stopClock);
  window.addEventListener("blur", stopClock);
  window.addEventListener("pagehide", () => {
    stopClock();
    if (opening?.finish) send("boundary", { opening: opening.key }).catch(logError);
  });
  async function init() {
    if (!document.documentElement) {
      await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
    }
    const response = await send("init");
    config ??= response.config;
    started = true;
    navigate();
    hideCards();
    const timer = setInterval(() => {
      if (!chrome.runtime?.id) {
        clearInterval(timer);
        started = false;
        id = null;
        pending = false;
        closeGate();
        document.documentElement.removeAttribute("data-sk-hide");
        return;
      }
      navigate();
      checkSchedule();
      checkGoalDay();
      if (gate) pauseBehindGate();
      else if (id) sample();
    }, 250);
  }
  init().catch(logError);
})();
