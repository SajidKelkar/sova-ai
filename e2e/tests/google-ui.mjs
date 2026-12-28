import { chromium, devices } from "playwright";
const b = await chromium.launch();
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FAKE_GIS = `window.google = { accounts: { id: {
  initialize(cfg) { window.__gisConfig = cfg; },
  renderButton(el, opts) { const b = document.createElement("button"); b.type = "button"; b.dataset.fakeGoogle = opts.text + "|" + opts.theme; b.textContent = "Google (" + opts.text + ")"; b.onclick = () => window.__gisConfig.callback({ credential: window.__nextCredential }); el.appendChild(b); },
  disableAutoSelect() { window.__autoSelectOff = (window.__autoSelectOff || 0) + 1; }
} } };`;
async function newPage(opts = { viewport: { width: 1280, height: 820 } }, gis = "fake") {
  const ctx = await b.newContext(opts);
  if (gis === "fake") await ctx.route("https://accounts.google.com/gsi/client", (route) => route.fulfill({ contentType: "text/javascript", body: FAKE_GIS }));
  // A real 1x1 PNG stands in for the (made-up) Google photo address, so the photo can load.
  await ctx.route("https://lh3.googleusercontent.com/**", (route) => route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") }));
  if (gis === "blocked") await ctx.route("https://accounts.google.com/**", (route) => route.abort("blockedbyclient"));
  const page = await ctx.newPage(); page.__errs = []; page.on("pageerror", (e) => page.__errs.push(e.message));
  await page.goto("http://localhost:5173/", { waitUntil: "networkidle" }); return page;
}
const id = Date.now();
const cred = (sub, email, name = "Google Person") => `test-google|${sub}|${email}|true|${name}`;
// 1) sign up with Google
const page = await newPage();
check("Google's script loads only after the page has painted (background, for guests)", await page.evaluate(() => { const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0; const s = performance.getEntriesByType("resource").find((r) => r.name.includes("accounts.google.com/gsi/client")); return !s || s.startTime > fcp; }));
await page.locator(".auth-pill-signup").click();
const gBtn = page.locator("[data-fake-google]");
await gBtn.waitFor();
check("sign-up dialog shows the Google button (sign up wording, dark style)", (await gBtn.getAttribute("data-fake-google")) === "signup_with|filled_black");
check("Google configured with this app's client ID, popup mode, no auto sign-in", await page.evaluate(() => window.__gisConfig.client_id.startsWith("146044650888-") && window.__gisConfig.ux_mode === "popup" && window.__gisConfig.auto_select === false));
check("email form is still there", (await page.locator("#signup-email").count()) === 1 && /or use your email/i.test(await page.getByRole("dialog").innerText()));
await page.screenshot({ path: "g-signup.png" });
const email = `ui.g${id}@gmail.com`;
await page.evaluate((c) => (window.__nextCredential = c), cred(`ui-${id}`, email, "Asha Verma"));
await gBtn.click();
await page.waitForSelector("aside >> text=New Chat", { timeout: 15000 });
check("signed in with Google, dialog closed", (await page.getByRole("dialog").count()) === 0 && (await page.locator(".auth-pill").count()) === 0);
check("greeting uses the Google name", /Asha/.test(await page.locator("h1").innerText()), await page.locator("h1").innerText());
await page.waitForTimeout(800);
check("sidebar shows the Google photo (loaded)", await page.locator('aside img[src^="https://lh3.googleusercontent.com/"]').first().evaluate((img) => img.complete && img.naturalWidth > 0).catch(() => false));
// Settings > Security for a Google-only account
await page.getByRole("button", { name: /Asha/ }).first().click(); await page.getByRole("menuitem", { name: "Settings" }).click();
const dlg = page.getByRole("dialog", { name: "Settings" });
await dlg.getByRole("navigation").getByRole("button", { name: "Security" }).click();
const sec = dlg.locator("section:not([hidden])");
check("Google-only account sees 'Set a password' (no current password field)", /Set a password/.test(await sec.innerText()) && (await page.locator("#current-password").count()) === 0);
check("Google shows as connected; disconnect is off until a password exists", /Connected/.test(await sec.innerText()) && (await sec.getByRole("button", { name: "Disconnect" }).isDisabled()));
await page.screenshot({ path: "g-security-google-only.png" });
await page.fill("#new-password", "Fr3sh!Passw0rd"); await page.fill("#confirm-password", "Fr3sh!Passw0rd");
await sec.getByRole("button", { name: "Set password" }).click(); await sleep(1500);
check("password set: toast, and the form becomes 'Change password'", (await page.locator("body").innerText()).includes("Password set") && /Change password/.test(await sec.innerText()) && (await page.locator("#current-password").count()) === 1);
check("disconnect is allowed now", await sec.getByRole("button", { name: "Disconnect" }).isEnabled());
await sec.getByRole("button", { name: "Disconnect" }).click(); await sleep(1500);
check("disconnected: toast, connect button back, photo removed", (await page.locator("body").innerText()).includes("Google account disconnected") && (await sec.locator("[data-fake-google]").count()) === 1 && (await page.locator('aside img[src^="https://lh3"]').count()) === 0);
await page.evaluate((c) => (window.__nextCredential = c), cred(`ui-${id}`, email));
await sec.locator("[data-fake-google]").click(); await sleep(1500);
check("reconnected from Settings", (await page.locator("body").innerText()).includes("Google account connected") && /Connected/.test(await sec.innerText()));
await page.keyboard.press("Escape");
// logout tells Google not to sign back in automatically
await page.getByRole("button", { name: /Asha/ }).first().click(); await page.getByRole("menuitem", { name: "Log out" }).click(); await page.locator(".auth-pill").waitFor();
check("logout disables Google auto sign-in", (await page.evaluate(() => window.__autoSelectOff || 0)) >= 1);
// 2) existing password account + Google with the same email -> explained, not linked
await sleep(1000);
const pwEmail = `ui.p${id}@gmail.com`;
await fetch("http://localhost:3000/api/user/signup", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:5173" }, body: JSON.stringify({ name: "Password Person", email: pwEmail, password: "Str0ng!Passw0rd" }) });
await page.locator(".auth-pill-login").click(); await page.locator("[data-fake-google]").waitFor();
check("log-in dialog uses 'sign in' wording", (await page.locator("[data-fake-google]").getAttribute("data-fake-google")).startsWith("signin_with"));
await page.evaluate((c) => (window.__nextCredential = c), cred(`ui-pw-${id}`, pwEmail));
await page.locator("[data-fake-google]").click(); await sleep(1500);
check("existing password account: clear message, stays signed out", /already exists.*Settings/.test(await page.getByRole("dialog").innerText()) && (await page.locator(".auth-pill").count()) === 1);
await page.screenshot({ path: "g-login-exists.png" });
check("no page errors", page.__errs.length === 0, JSON.stringify(page.__errs));
// 3) light theme uses the outlined button
const light = await b.newContext({ viewport: { width: 1280, height: 820 } }); await light.addInitScript(() => localStorage.setItem("sova-theme", "light"));
await light.route("https://accounts.google.com/gsi/client", (route) => route.fulfill({ contentType: "text/javascript", body: FAKE_GIS }));
const lp = await light.newPage(); await lp.goto("http://localhost:5173/", { waitUntil: "networkidle" }); await lp.locator(".auth-pill-login").click(); await lp.locator("[data-fake-google]").waitFor();
check("light theme: outlined Google button", (await lp.locator("[data-fake-google]").getAttribute("data-fake-google")) === "signin_with|outline");
await lp.screenshot({ path: "g-login-light.png" });
// 4) Google blocked: friendly note, email login still works
const blocked = await newPage({ viewport: { width: 1280, height: 820 } }, "blocked");
await blocked.locator(".auth-pill-login").click(); await sleep(2500);
check("Google blocked: friendly note, email form still works", /unavailable right now/.test(await blocked.getByRole("dialog").innerText()) && (await blocked.locator("#login-email").isEnabled()));
check("Google blocked: no page errors", blocked.__errs.length === 0, JSON.stringify(blocked.__errs));
// 5) phone layout
const m = await newPage({ ...devices["Pixel 7"] });
await m.locator(".auth-pill-signup").tap(); await m.locator("[data-fake-google]").waitFor();
check("phone: dialog fits, no sideways scroll", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
await m.screenshot({ path: "g-signup-phone.png" });
// 6) the real Google script (informational: needs the origin to be allowed in Google Cloud)
const real = await newPage({ viewport: { width: 1280, height: 820 } }, "real");
await real.locator(".auth-pill-login").click(); await sleep(6000);
const frames = await real.locator('iframe[src*="accounts.google.com"]').count();
console.log("INFO real Google button iframe rendered locally:", frames > 0, "| note:", (await real.getByRole("dialog").innerText()).match(/unavailable[^.]*\./)?.[0] ?? "none");
await real.screenshot({ path: "g-real-local.png" });
console.log(results.every(Boolean) ? "ALL GOOGLE UI CHECKS PASSED" : "SOME GOOGLE UI CHECKS FAILED");
await b.close();
