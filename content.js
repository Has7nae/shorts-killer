(() => {
  "use strict";
  const questions = [
    "Ты открыл Shorts специально или по привычке?",
    "Сколько времени ты готов потратить на ленту?",
    "Что ты собирался сделать, когда открыл YouTube?",
    "После этого ролика ты сможешь остановиться?"
  ];
  let config, id, gate, generation = 0, pending = false, started = false;
  let previous, run, pausedByUs;
  const route = () => SK.shortId(location.pathname);
  const send = async (type, extra = {}) => {
    const reply = await chrome.runtime.sendMessage({ type, ...extra });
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
    if (run) send("time", run).catch(logError);
    run = null;
  }
  function stopClock() {
    previous = null;
    flush();
  }
  // Sample only advancing media. Ignore stalls, hidden tabs, suspended timers and seeks.
  function sample() {
    if (!id || pending || gate || !document.hasFocus() || document.hidden) return stopClock();
    const v = activeVideo();
    if (!v || v.paused || v.ended || v.seeking || v.readyState < 2) return stopClock();
    const now = Date.now();
    const elapsed = now - previous?.at;
    const advance = v.currentTime - previous?.position;
    if (previous?.video === v && elapsed > 0 && elapsed < 1250 &&
        advance > 0 && advance < elapsed * v.playbackRate / 1000 + 0.5) {
      run ??= { start: previous.at, mode: config.mode };
      run.end = now;
      if (run.end - run.start >= 4000) flush();
    } else flush();
    previous = { video: v, position: v.currentTime, at: now };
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
    gate = null;
  }
  function home() { location.replace(location.origin + "/"); }
  function leave() {
    if (!gate || pending) return;
    pending = true;
    const token = generation;
    send("exit").catch(logError).finally(() => { if (token === generation) home(); });
  }
  function showGate(used) {
    closeGate();
    const dialog = document.createElement("dialog");
    dialog.id = "sk-pause";
    function el(name, text) {
      const node = document.createElement(name);
      node.textContent = text;
      dialog.append(node);
      return node;
    }
    el("small", "SHORTS KILLER   /   ПАУЗА");
    const title = el("h2", questions[Math.floor(Math.random() * questions.length)]);
    title.id = "sk-question";
    dialog.setAttribute("aria-labelledby", title.id);
    el("p", config.dailyLimit ? "Разрешено сегодня " + used + " из " + config.dailyLimit : "Дневной лимит выключен");
    const back = el("button", "На главную YouTube");
    back.autofocus = true;
    back.onclick = leave;
    dialog.oncancel = e => { e.preventDefault(); leave(); };
    const allow = el("button", "");
    const until = performance.now() + config.timerSeconds * 1000;
    function tick() {
      const left = Math.ceil((until - performance.now()) / 1000);
      allow.disabled = left > 0 || pending;
      allow.textContent = left > 0 ? "Продолжить через " + left + " с" : "Посмотреть ролик";
    }
    gate = { dialog, timer: setInterval(tick, 200) };
    allow.onclick = () => {
      if (!pending && route() === id) request("allow");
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
  async function request(type) {
    const token = ++generation;
    pending = true;
    if (config.mode !== "observe") pauseBehindGate();
    try {
      const response = await send(type, { mode: config.mode });
      if (token !== generation || route() !== id) return;
      if (response.action === "retry") return request("recheck");
      config = response.config;
      if (response.action === "block") { home(); return; }
      pending = false;
      if (response.action === "ask") showGate(response.used);
      else { closeGate(); resume(); sample(); }
    } catch (e) {
      if (token !== generation) return;
      pending = false;
      logError(e);
      closeGate();
      resume();
    }
  }
  function navigate() {
    if (!started) return;
    const next = route();
    if (id === next) return;
    stopClock();
    generation++;
    pending = false;
    pausedByUs = null;
    closeGate();
    id = next;
    hideCards();
    if (id) request("enter");
  }
  function applyConfig(next) {
    if (!started) { config = next; return; }
    const current = config;
    config = next;
    hideCards();
    if (!id) return;
    if (current.mode !== next.mode) {
      stopClock();
      closeGate();
      request("enter");
    } else if (gate && !pending &&
        (current.timerSeconds !== next.timerSeconds || current.dailyLimit !== next.dailyLimit)) {
      request("recheck");
    }
  }
  chrome.runtime.onMessage.addListener(msg => {
    if (msg.type === "config") applyConfig(msg.config);
  });
  document.addEventListener("yt-navigate-finish", navigate);
  window.addEventListener("popstate", navigate);
  window.addEventListener("pageshow", navigate);
  for (const name of ["play", "playing"]) document.addEventListener(name, () => {
    navigate();
    if (gate || (pending && config?.mode !== "observe")) pauseBehindGate();
    else if (!previous) sample();
  }, true);
  for (const name of ["pause", "waiting", "seeking", "ended"]) {
    document.addEventListener(name, e => { if (previous?.video === e.target) stopClock(); }, true);
  }
  document.addEventListener("visibilitychange", stopClock);
  window.addEventListener("blur", stopClock);
  window.addEventListener("pagehide", stopClock);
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
      if (gate) pauseBehindGate();
      else if (id) sample();
    }, 250);
  }
  init().catch(logError);
})();
