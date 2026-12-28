import { chromium, devices } from "playwright";
const b = await chromium.launch(process.platform === "win32" ? { args: ["--enable-gpu", "--use-angle=d3d11", "--ignore-gpu-blocklist"] } : {});
for (let i = 0; i < 60; i++) { try { await fetch("http://localhost:3000/health"); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FAKE_GIS = `window.google = { accounts: { id: { initialize(c) { window.__gis = c; }, renderButton(el, o) { const b = document.createElement("button"); b.type = "button"; b.dataset.fakeGoogle = o.text; b.textContent = "Google"; b.onclick = () => window.__gis.callback({ credential: window.__nextCredential }); el.appendChild(b); }, disableAutoSelect() {} } } };`;
// 1) button readiness with the REAL Google script (preloaded while idle)
for (const [label, opts, throttle] of [["desktop", { viewport: { width: 1280, height: 820 } }, false], ["phone 4x", { ...devices["Pixel 7"] }, true]]) {
  const ctx = await b.newContext(opts); const page = await ctx.newPage();
  if (throttle) await (await ctx.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.goto("http://localhost:5173/", { waitUntil: "networkidle" }); await page.locator(".auth-pill").waitFor(); await sleep(3500);
  const preloaded = await page.evaluate(() => !!document.querySelector('script[src*="accounts.google.com/gsi/client"]'));
  const t0 = Date.now(); await page.locator(".auth-pill-login").click();
  await page.locator('iframe[src*="accounts.google.com"]').waitFor({ state: "attached", timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: 20000 }).catch(() => {});
  console.log(`INFO ${label}: script preloaded=${preloaded}, Google button ready ${Date.now() - t0}ms after opening (was ~870ms desktop / ~1500ms phone)`);
  check(`${label}: Google script preloaded while idle`, preloaded);
  await ctx.close();
}
// signed-in users never download Google's script on the home page
{
  const email = `noload${Date.now()}@test.com`;
  const ctx = await b.newContext({ viewport: { width: 1280, height: 820 } }); const page = await ctx.newPage();
  await page.goto("http://localhost:5173/", { waitUntil: "networkidle" });
  await page.locator(".auth-pill-signup").click(); await page.fill("#signup-name", "No Load"); await page.fill("#signup-email", email); await page.fill("#signup-password", "Str0ng!Passw0rd");
  await page.getByRole("dialog").locator("form button[type=submit]").click(); await page.waitForSelector("aside >> text=New Chat");
  const ctx2 = await b.newContext({ viewport: { width: 1280, height: 820 }, storageState: await ctx.storageState() }); const p2 = await ctx2.newPage();
  await p2.goto("http://localhost:5173/", { waitUntil: "networkidle" }); await p2.waitForSelector("aside >> text=New Chat"); await sleep(3500);
  check("signed-in users do not download Google's script", (await p2.evaluate(() => !!document.querySelector('script[src*="accounts.google.com"]'))) === false);
  await ctx.close(); await ctx2.close();
}
// 2) round trips + overlay, with the stand-in Google button
async function fakePage() {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 820 } });
  await ctx.route("https://accounts.google.com/gsi/client", (route) => route.fulfill({ contentType: "text/javascript", body: FAKE_GIS }));
  const page = await ctx.newPage(); page.__api = []; page.__errs = [];
  page.on("request", (r) => { if (r.url().includes(":3000/api/user/")) page.__api.push(r.method() + " " + new URL(r.url()).pathname); });
  page.on("pageerror", (e) => page.__errs.push(e.message));
  await page.goto("http://localhost:5173/", { waitUntil: "networkidle" }); await page.locator(".auth-pill").waitFor(); await sleep(800);
  page.__api.length = 0; return page;
}
const id = Date.now();
{
  const page = await fakePage();
  await page.route("**/api/user/google", async (route) => { await sleep(1500); route.continue(); }); // a slow server
  await page.locator(".auth-pill-signup").click(); await page.locator("[data-fake-google]").waitFor();
  await page.evaluate((c) => (window.__nextCredential = c), `test-google|rt-${id}|rt${id}@gmail.com|true|Round Trip`);
  await page.evaluate(() => { const btn = document.querySelector("[data-fake-google]"); btn.addEventListener("click", () => (window.__clickAt = performance.now()), { capture: true }); new MutationObserver(() => { if (!window.__overlayAt && document.body.innerText.includes("Signing you in with Google")) window.__overlayAt = performance.now(); }).observe(document.body, { subtree: true, childList: true, characterData: true }); });
  await page.locator("[data-fake-google]").click();
  await page.waitForFunction(() => window.__overlayAt, null, { timeout: 3000 }).catch(() => {});
  const overlayMs = await page.evaluate(() => (window.__overlayAt ? Math.round(window.__overlayAt - window.__clickAt) : -1));
  check("overlay appears at once while Sova signs you in", overlayMs >= 0 && overlayMs < (process.env.CI ? 300 : 100), `${overlayMs}ms`);  await page.screenshot({ path: "g-overlay.png" });
  await page.waitForSelector("aside >> text=New Chat", { timeout: 15000 });
  await sleep(600);
  const calls = page.__api.filter((c) => !c.endsWith("/stats"));
  check("Google sign-in: one server call (no extra profile request)", JSON.stringify(calls) === JSON.stringify(["POST /api/user/google"]), JSON.stringify(page.__api));
  check("no page errors", page.__errs.length === 0, JSON.stringify(page.__errs));
}
{
  const page = await fakePage();
  await page.locator(".auth-pill-signup").click();
  await page.fill("#signup-name", "Fast Signup"); await page.fill("#signup-email", `fast${id}@test.com`); await page.fill("#signup-password", "Str0ng!Passw0rd");
  const t = Date.now(); await page.getByRole("dialog").locator("form button[type=submit]").click(); await page.waitForSelector("aside >> text=New Chat");
  await sleep(600);
  check("email sign-up: one server call (was sign up + log in + profile)", JSON.stringify(page.__api) === JSON.stringify(["POST /api/user/signup"]), JSON.stringify(page.__api));
  console.log(`INFO email sign-up took ${Date.now() - t}ms locally`);
  await page.getByRole("button", { name: /Fast Signup/ }).first().click(); await page.getByRole("menuitem", { name: "Log out" }).click(); await page.locator(".auth-pill").waitFor(); await sleep(400);
  page.__api.length = 0;
  await page.locator(".auth-pill-login").click(); await page.fill("#login-email", `fast${id}@test.com`); await page.fill("#login-password", "Str0ng!Passw0rd");
  await page.getByRole("dialog").locator("form button[type=submit]").click(); await page.waitForSelector("aside >> text=New Chat"); await sleep(600);
  check("email log-in: one server call", JSON.stringify(page.__api) === JSON.stringify(["POST /api/user/login"]), JSON.stringify(page.__api));
  const menuText = await (async () => { await page.getByRole("button", { name: /Fast Signup/ }).first().click(); await page.getByRole("menu", { name: "Account" }).waitFor(); await sleep(400); return page.getByRole("menu", { name: "Account" }).innerText(); })();
  check("profile from the sign-in reply is complete (usage + member since)", /Usage/.test(menuText) && /Member since/.test(menuText), menuText.slice(0, 200));
}
// 3) older backend (reply without profile): still signs in via the fallback
{
  const page = await fakePage();
  await page.route("**/api/user/login", async (route) => { const r = await route.fetch(); const body = await r.json(); delete body.profile; route.fulfill({ response: r, body: JSON.stringify(body) }); });
  await page.locator(".auth-pill-login").click(); await page.fill("#login-email", `fast${id}@test.com`); await page.fill("#login-password", "Str0ng!Passw0rd");
  await page.getByRole("dialog").locator("form button[type=submit]").click(); await page.waitForSelector("aside >> text=New Chat", { timeout: 15000 });
  check("older backend without the profile in the reply: still signs in", (await page.locator(".auth-pill").count()) === 0 && page.__api.includes("GET /api/user/profile"), JSON.stringify(page.__api));
}
console.log(results.every(Boolean) ? "ALL SPEED CHECKS PASSED" : "SOME SPEED CHECKS FAILED");
await b.close();
