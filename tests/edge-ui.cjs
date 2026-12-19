const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { withBrowser, withProfile } = require("./edge.cjs");

async function capture(page, name, selector) {
  if (!process.env.SK_SCREENSHOTS) return;
  const target = selector ? page.locator(selector) : page;
  await target.screenshot({ path: path.join(process.env.SK_SCREENSHOTS, name + ".png"), animations: "disabled" });
}

async function checkTheme(page, expected, root = "html") {
  await page.waitForSelector(root + '[data-sk-theme="' + expected + '"]');
  const contrast = await page.locator(root).evaluate(element => {
    const css = getComputedStyle(element);
    const lum = key => {
      const color = css.getPropertyValue("--sk-" + key).trim();
      const hex = color.length === 4 ? color.replace(/[0-9a-f]/gi, "$&$&") : color;
      const bytes = hex.match(/[0-9a-f]{2}/gi);
      return bytes.reduce((sum, hex, index) => {
        const c = parseInt(hex, 16) / 255;
        const linear = c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
        return sum + linear * [.2126, .7152, .0722][index];
      }, 0);
    };
    const ratio = (front, back) => {
        const a = lum(front), b = lum(back);
        return (Math.max(a,b) + .05) / (Math.min(a,b) + .05);
    };
    return {
      text: [ratio("ink","card"), ratio("muted","card"), ratio("muted","page"),
        ratio("muted","soft"), ratio("accent","active"), ratio("on-button","button")],
      bars: [ratio("bar","card"), ratio("fill","card")]
    };
  });
  assert.ok(Math.min(...contrast.text) >= 4.5, expected + " text " + contrast.text);
  assert.ok(Math.min(...contrast.bars) >= 3, expected + " bars " + contrast.bars);
}

async function checkLayout(page) {
  const clipped = await page.evaluate(() => Array.from(document.querySelectorAll(
    "html,body,section,article,.sk-row,h1,h2,p,label,button,.sk-caption"))
    .filter(node => node.clientWidth && node.scrollWidth > node.clientWidth + 1)
    .map(node => node.id || node.className || node.tagName));
  assert.deepEqual(clipped, []);
}

async function preview(page) {
  await page.goto(pathToFileURL(path.resolve(__dirname, "../preview/index.html")).href);
  const go = name => page.click('nav [data-go="' + name + '"]');
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await checkTheme(page, colorScheme);
    for (const view of ["start", "panel", "popup", "question", "break", "end"]) {
      await go(view);
      await page.waitForSelector('nav [aria-current][data-go="' + view + '"]');
      await checkLayout(page);
      await capture(page, view + "-" + colorScheme);
    }
  }
  await page.selectOption("#theme", "light");
  await checkTheme(page, "light");
  await page.selectOption("#theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await checkTheme(page, "dark");
  await go("start");
  await page.locator("#presets button").nth(2).click();
  await page.click("#start-next");
  assert.equal(await page.inputValue("#minutes"), "30");
  await page.click("#chart button:first-child");
  assert.match(await page.innerText("#chart-note"), /32 мин/);
  await page.click("#chart button:first-child");
  assert.match(await page.innerText("#chart-note"), /За 7 дней/);
  await page.fill("#minutes", "45");
  await page.click("#save");
  await go("popup");
  assert.match(await page.textContent("#remaining"), /33 мин/);
  await page.selectOption("#profile", "1");
  assert.match(await page.textContent("#remaining"), /48 мин/);
  await page.click("#open-settings");
  await page.selectOption("#state", "empty");
  assert.ok(await page.isVisible("#empty"));
  await page.selectOption("#state", "locked");
  for (const id of ["profile", "minutes", "count", "save"]) assert.ok(await page.isDisabled("#" + id));
  await page.selectOption("#state", "limit");
  await page.click("#show-limit");
  await page.click("#home");
  assert.match(await page.textContent("#result-title"), /главную YouTube/);
  await go("question");
  assert.ok(await page.isDisabled("#watch"));
  await page.locator("#answers button").first().click();
  await page.click("#watch");
  assert.match(await page.textContent("#result-title"), /разрешён/);
  await page.setViewportSize({ width: 376, height: 780 });
  await go("start");
  await page.click("#create");
  await page.fill("#name", "Подготовка к экзаменам и самостоятельная работа после школы");
  await page.click("#save");
  assert.ok(await page.isVisible("#profile-name"));
  assert.match(await page.textContent("#profile-name"), /после школы/);
  for (const view of ["panel", "popup", "start", "question", "break", "end"]) {
    await go(view);
    await checkLayout(page);
  }
  console.log("OK: six mockups, three themes, contrast, widths 1280 and 376, profile and limit scenarios");
}

async function live(popup, send) {
  await send("selectProfile", { id: "moderate" });
  await popup.reload();
  await popup.waitForSelector("#active-profile");
  await popup.setViewportSize({ width: 376, height: 600 });
  const site = await popup.context().newPage();
  // Локальная заглушка проверяет внедрение скрипта и стилей без запросов к YouTube.
  await site.route("**/*", route => route.fulfill({ contentType: "text/html",
    body: '<!doctype html><html lang="ru"><body><p>Обычная страница</p></body></html>' }));
  await site.goto("https://www.youtube.com/shorts/test");
  await site.waitForSelector("#sk-pause[open]");
  assert.equal(await site.locator("html").getAttribute("data-sk-theme"), null);
  for (const colorScheme of ["dark", "light"]) {
    await Promise.all([popup.emulateMedia({ colorScheme }), site.emulateMedia({ colorScheme })]);
    await checkTheme(popup, colorScheme);
    await checkTheme(site, colorScheme, "#sk-pause");
    await checkLayout(popup);
    await capture(popup, "live-" + colorScheme, "body");
    await capture(site, "gate-" + colorScheme, "#sk-pause");
  }
  await popup.click("#options");
  await popup.selectOption("#theme", "dark");
  await checkLayout(popup);
  assert.ok(await popup.locator("form label").first().evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 14));
  await checkTheme(popup, "dark");
  await popup.click("#back");
  await checkTheme(popup, "light");
  await popup.click("#options");
  await popup.selectOption("#theme", "dark");
  await capture(popup, "settings", "body");
  await popup.click("#settings .sk-primary");
  await checkTheme(site, "dark", "#sk-pause");
  await popup.reload();
  await popup.waitForSelector("#active-profile");
  await checkTheme(popup, "dark");
  await site.keyboard.press("Escape");
  await site.waitForURL("https://www.youtube.com/");
  assert.equal(await site.locator("#sk-pause").count(), 0);
  console.log("OK: popup, saved preference, system changes, in-page dialog and Escape");
}

withProfile(profile => withBrowser(profile, async (popup, send) => {
  const errors = [];
  const page = await popup.context().newPage();
  popup.context().setDefaultTimeout(5000);
  for (const target of [popup, page]) target.on("pageerror", e => errors.push(e.message));
  await preview(page);
  await live(popup, send);
  assert.deepEqual(errors, []);
})).catch(error => { console.error(error); process.exitCode = 1; });
