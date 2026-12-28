import { chromium, devices } from "playwright";
const b = await chromium.launch();
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
const panelBg = (page) => page.evaluate(() => getComputedStyle(document.querySelector('[aria-modal="true"] > .relative')).backgroundColor);
const solid = (c) => /^rgb\(/.test(c) || /, 1\)$/.test(c);
for (const theme of ["dark", "light"]) {
  const ctx = await b.newContext({ ...devices["Pixel 7"] });
  await ctx.addInitScript((t) => localStorage.setItem("sova-theme", t), theme);
  const p = await ctx.newPage();
  await p.goto("http://localhost:5173/", { waitUntil: "networkidle" }); await p.waitForTimeout(1500);
  await p.locator(".auth-pill-signup").tap(); await p.waitForTimeout(700);
  let bg = await panelBg(p); check(`${theme}: sign-up panel is solid`, solid(bg), bg);
  await p.screenshot({ path: `solid-signup-${theme}.png` });
  await p.getByRole("dialog").getByRole("button", { name: "Sign in" }).tap(); await p.waitForTimeout(600);
  bg = await panelBg(p); check(`${theme}: log-in panel is solid`, solid(bg), bg);
  await p.screenshot({ path: `solid-login-${theme}.png` });
  await ctx.close();
}
// desktop keeps the frosted glass
const d = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
await d.goto("http://localhost:5173/", { waitUntil: "networkidle" }); await d.locator(".auth-pill-signup").click(); await d.waitForTimeout(600);
const dbg = await d.evaluate(() => { const el = document.querySelector('[aria-modal="true"] > .relative'); const cs = getComputedStyle(el); return cs.backdropFilter + " | " + cs.backgroundColor; });
check("desktop: frosted glass unchanged", /blur/.test(dbg), dbg);
console.log(results.every(Boolean) ? "ALL DIALOG CHECKS PASSED" : "SOME DIALOG CHECKS FAILED");
await b.close();
