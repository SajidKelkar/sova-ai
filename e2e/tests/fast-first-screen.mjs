import { chromium } from "playwright";
// With a GPU (Windows here, like real users' browsers) the background effects stay on. Machines without
// one (GitHub's Linux runners) are too slow for them, and the page switches to lite effects instead.
const HAS_GPU = process.platform === "win32";
const b = await chromium.launch(HAS_GPU ? { args: ["--enable-gpu", "--use-angle=d3d11", "--ignore-gpu-blocklist"] } : {});
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
const URL = "http://localhost:5173/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slowProfile = async (page, ms) => page.route(/\/api\/user\/profile$/, async (route) => { await sleep(ms); route.continue().catch(() => {}); });
// 1) guest + sleeping server
{
  const page = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await page.addInitScript(() => new MutationObserver(() => { if (!window.__fxOnAt && document.querySelector(".surface-app")?.dataset.fx === "on") window.__fxOnAt = performance.now(); }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-fx"] }));
  await slowProfile(page, 20000);
  const t0 = Date.now(); await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.locator(".auth-pill").waitFor({ timeout: 5000 }).catch(() => {});
  const ms = Date.now() - t0;
  check("guest: Log in / Sign up show without waiting for the server", (await page.locator(".auth-pill").isVisible()) && ms < 3000, `${ms}ms`);
  check("guest: message box is usable right away", await page.getByLabel("Message input").isEnabled());
  check("guest: background effects switch on only after the first paint", await page.evaluate(() => (window.__fxOnAt ?? Infinity) > (performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0)));
  await page.waitForTimeout(5000); // longer than the frame-rate check (about 4 s)
  if (HAS_GPU) {
    check("effects switch on after the page is idle", (await page.evaluate(() => document.querySelector(".surface-app").dataset.fx)) === "on");
    check("effects visible after fading in", await page.evaluate(() => getComputedStyle(document.querySelector(".atmosphere")).visibility === "visible" && Number(getComputedStyle(document.querySelector(".atmosphere")).opacity) > 0.9));
    check("with a GPU the full effects are kept", !(await page.evaluate(() => document.documentElement.classList.contains("fx-lite"))));
  }
  // 3) log in while the slow background check (no cookie) is still pending
  const email = `hint${Date.now()}@test.com`;
  await fetch("http://localhost:3000/api/user/signup", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:5173" }, body: JSON.stringify({ name: "Hint User", email, password: "Str0ng!Passw0rd" }) });
  await page.unroute(/\/api\/user\/profile$/);
  let first = true;
  await page.route(/\/api\/user\/profile$/, async (route) => { if (first) { first = false; await sleep(6000); } route.continue().catch(() => {}); });
  await page.reload({ waitUntil: "domcontentloaded" }); await page.locator(".auth-pill").waitFor();
  await page.locator(".auth-pill-login").click(); await page.fill("#login-email", email); await page.fill("#login-password", "Str0ng!Passw0rd");
  await page.getByRole("dialog").locator("form button[type=submit]").click();
  await page.waitForSelector("aside >> text=New Chat", { timeout: 15000 });
  await page.waitForTimeout(7000); // the slow, cookie-less first check answers now
  check("a late background answer does not undo the sign-in", (await page.locator("aside >> text=New Chat").count()) === 1 && (await page.locator(".auth-pill").count()) === 0);
  // 2) returning signed-in user: no guest flash while the server is slow
  await page.unroute(/\/api\/user\/profile$/); await slowProfile(page, 1200); // under the 2 s limit
  await page.addInitScript(() => { window.__pillSeen = false; new MutationObserver(() => { if (document.querySelector(".auth-pill")) window.__pillSeen = true; }).observe(document, { subtree: true, childList: true }); });
  await page.reload({ waitUntil: "domcontentloaded" }); await page.waitForSelector("aside >> text=New Chat", { timeout: 15000 });
  check("signed-in user: no guest view flash while checking", (await page.evaluate(() => window.__pillSeen)) === false);
  // 5) logout clears the hint
  await page.unroute(/\/api\/user\/profile$/);
  await page.getByRole("button", { name: /Hint User/ }).first().click(); await page.getByRole("menuitem", { name: "Log out" }).click();
  await page.locator(".auth-pill").waitFor();
  await slowProfile(page, 20000);
  const t1 = Date.now(); await page.reload({ waitUntil: "domcontentloaded" }); await page.locator(".auth-pill").waitFor({ timeout: 5000 }).catch(() => {});
  check("after logout the buttons show instantly again", (await page.locator(".auth-pill").isVisible()) && Date.now() - t1 < 3000, `${Date.now() - t1}ms`);
}
// 4) first visit of an already signed-in user (no hint yet): guest view, then switches to signed in
{
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } }); const page = await ctx.newPage();
  await page.goto(URL, { waitUntil: "networkidle" });
  const email = `nohint${Date.now()}@test.com`;
  await page.locator(".auth-pill-signup").click(); await page.fill("#signup-name", "No Hint"); await page.fill("#signup-email", email); await page.fill("#signup-password", "Str0ng!Passw0rd");
  await page.getByRole("dialog").locator("form button[type=submit]").click(); await page.waitForSelector("aside >> text=New Chat");
  await page.evaluate(() => localStorage.removeItem("sova-signed-in"));
  await page.reload({ waitUntil: "networkidle" }); await page.waitForTimeout(1500);
  check("no hint but a valid session: ends up signed in", (await page.locator("aside >> text=New Chat").count()) === 1);
  check("the hint is restored", (await page.evaluate(() => localStorage.getItem("sova-signed-in"))) === "1");
}
// 6) returning guest who only saved a theme / text size, server asleep: buttons at once
{
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(() => { localStorage.setItem("sova-theme", "light"); localStorage.setItem("sova-text-size", "lg"); });
  const page = await ctx.newPage(); await slowProfile(page, 20000);
  const t0 = Date.now(); await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.locator(".auth-pill").waitFor({ timeout: 5000 }).catch(() => {});
  const ms = Date.now() - t0;
  check("returning guest with saved settings: Log in / Sign up show at once", (await page.locator(".auth-pill").isVisible()) && ms < 1500, `${ms}ms`);
  await ctx.close();
}
// 7) signed in last time, server very slow: buttons after ~2 s, then the check signs them in,
//    closing a Log in dialog they opened meanwhile
{
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } }); const page = await ctx.newPage();
  await page.goto(URL, { waitUntil: "networkidle" });
  const email = `slow${Date.now()}@test.com`;
  await page.locator(".auth-pill-signup").click(); await page.fill("#signup-name", "Slow Server"); await page.fill("#signup-email", email); await page.fill("#signup-password", "Str0ng!Passw0rd");
  await page.getByRole("dialog").locator("form button[type=submit]").click(); await page.waitForSelector("aside >> text=New Chat");
  await slowProfile(page, 7000);
  const t0 = Date.now(); await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".auth-pill").waitFor({ timeout: 6000 }).catch(() => {});
  const ms = Date.now() - t0;
  check("signed in last time + slow server: Log in / Sign up show within ~2 s", (await page.locator(".auth-pill").isVisible()) && ms < 4000, `${ms}ms`);
  await page.locator(".auth-pill-login").click();
  check("the Log in dialog opens while the check is still running", await page.locator("#login-email").isVisible());
  await page.waitForSelector("aside >> text=New Chat", { timeout: 15000 }).catch(() => {});
  check("when the server answers they are signed in", (await page.locator("aside >> text=New Chat").count()) === 1 && (await page.locator(".auth-pill").count()) === 0);
  check("the Log in dialog closed by itself", (await page.locator("#login-email").count()) === 0);
  await ctx.close();
}
// 9) Without graphics acceleration the page switches to lite effects and stays smooth
{
  const slow = await chromium.launch({ args: ["--disable-gpu"] });
  const page = await (await slow.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await page.goto(URL, { waitUntil: "networkidle" });
  const lite = await page.waitForFunction(() => document.documentElement.classList.contains("fx-lite"), null, { timeout: 12000 }).then(() => true, () => false);
  check("without a GPU the page switches to lite effects", lite);
  check("lite effects: no blur and no animated background", await page.evaluate(() =>
    getComputedStyle(document.querySelector(".atmosphere")).visibility === "hidden" &&
    Array.from(document.querySelectorAll("*")).every((el) => ["none", ""].includes(getComputedStyle(el).backdropFilter || ""))));
  await page.waitForTimeout(1500); // let the page settle after switching
  const fps = await page.evaluate(() => new Promise((r) => { let n = 0; const t0 = performance.now(); const f = () => { n += 1; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else r(n); }; requestAnimationFrame(f); }));
  check("lite effects: the page draws smoothly", fps >= 30, `${fps} fps`);
  await page.reload({ waitUntil: "networkidle" });
  check("lite effects are remembered for the tab (no slow start after a refresh)", await page.evaluate(() => document.documentElement.classList.contains("fx-lite") && document.querySelector(".surface-app").dataset.fx !== "on"));
  await slow.close();
}
console.log(results.every(Boolean) ? "ALL LOAD CHECKS PASSED" : "SOME LOAD CHECKS FAILED");
await b.close();
