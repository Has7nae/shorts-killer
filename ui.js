/* Оформление общее для страниц расширения и изолированного окна на YouTube. */
const SKUI = (() => {
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  let preference = "system";
  let root;

  function paint() {
    if (!root) return;
    const system = scheme.matches ? "dark" : "light";
    root.dataset.skTheme = preference === "system" ? system : preference;
  }
  scheme.addEventListener("change", paint);

  function theme(value, target = document.documentElement) {
    preference = value === "dark" || value === "light" ? value : "system";
    root = target;
    paint();
  }

  function chart(container, days, summary) {
    const peak = Math.max(1, ...days.map(day => day.value));
    const note = summary.querySelector(".sk-row");
    const detail = summary.querySelector("output");
    // У выбранного столбца показываем дату и значение вместо суммы за неделю.
    const reset = () => {
      note.hidden = false;
      detail.hidden = true;
      for (const button of container.children) button.setAttribute("aria-pressed", "false");
    };
    const columns = days.map(({ label, title, value, missing }) => {
      const column = document.createElement("button");
      column.type = "button";
      column.title = title;
      column.setAttribute("aria-label", title);
      column.setAttribute("aria-pressed", "false");
      column.onclick = () => {
        const selected = column.getAttribute("aria-pressed") === "true";
        reset();
        if (selected) return;
        column.setAttribute("aria-pressed", "true");
        note.hidden = true;
        detail.textContent = title;
        detail.hidden = false;
      };
      column.onblur = reset;
      const bar = document.createElement("i");
      bar.style.height = Math.max(2, 74 * value / peak) + "%";
      if (missing) bar.style.opacity = ".35";
      column.append(bar, label);
      return column;
    });
    reset();
    container.replaceChildren(...columns);
  }
  function remainingText({ views, ms }) {
    const parts = [];
    if (views !== null) parts.push("Роликов: " + views);
    if (ms !== null) parts.push("Время: " + SK.duration(ms));
    return parts.join(" · ");
  }

  return { theme, chart, remainingText };
})();
