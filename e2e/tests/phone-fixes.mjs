import { chromium, devices } from "playwright";
const b = await chromium.launch();
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : d); };
const p = await (await b.newContext({ ...devices["Pixel 7"] })).newPage();
const errs = []; p.on("pageerror", (e) => errs.push(e.message));
await p.goto("http://localhost:5173/", { waitUntil: "networkidle" }); await p.waitForTimeout(2000);
// theme on phone: quick fade, never stuck
const t = await p.evaluate(() => new Promise((resolve) => {
  const start = performance.now(); let sawFade = false;
  document.querySelector('[aria-label="Switch to light theme"]').click();
  const poll = () => { const c = document.documentElement.classList; if (c.contains("theme-fade")) sawFade = true;
    if (c.contains("theme-fade") || c.contains("theme-reveal")) requestAnimationFrame(poll); else resolve({ ms: Math.round(performance.now() - start), sawFade, light: !c.contains("dark") }); };
  requestAnimationFrame(poll);
}));
check("phone: theme switch uses the quick fade", t.sawFade && t.light, JSON.stringify(t));
check("phone: theme switch finishes fast (<900ms headless)", t.ms < 900, JSON.stringify(t));
check("phone: page is clickable after switch", await p.evaluate(() => document.elementFromPoint(200, 400)?.tagName !== "HTML"));
// rapid toggles never leave it stuck
for (let i = 0; i < 4; i++) await p.evaluate(() => document.querySelector('[aria-label^="Switch to"]').click());
await p.waitForTimeout(1500);
check("phone: rapid toggling leaves nothing stuck", await p.evaluate(() => !/theme-(fade|reveal)/.test(document.documentElement.className)));
// signup dialog
await p.locator(".auth-pill-signup").tap(); await p.waitForTimeout(700);
check("phone: no keyboard pop-up (nothing auto-focused)", await p.evaluate(() => document.activeElement?.tagName !== "INPUT"));
const age = p.locator("#signup-age");
check("age field has no spinner arrows (text input)", (await age.getAttribute("type")) === "text" && (await age.getAttribute("inputmode")) === "numeric");
await age.fill("2a5x7"); check("age keeps digits only", (await age.inputValue()) === "257", await age.inputValue());
await age.fill("1234"); check("age is capped at 3 digits", (await age.inputValue()).length <= 3, await age.inputValue());
const pos = await p.evaluate(() => { const l = document.querySelector('label[for="signup-age"]'); const tag = l.querySelector("span").getBoundingClientRect(); const lb = l.getBoundingClientRect(); return { gap: tag.left - lb.left, mid: Math.abs((tag.top + tag.bottom) / 2 - (lb.top + lb.bottom) / 2) }; });
check("'Optional' sits right next to 'Age', vertically centered", pos.gap < 60 && pos.mid < 3, JSON.stringify(pos));
// age validation still works
await age.fill("5");
await p.fill("#signup-name", "Test User"); await p.fill("#signup-email", "x" + Date.now() + "@t.com"); await p.fill("#signup-password", "Str0ng!Passw0rd");
await p.getByRole("dialog").locator("form button[type=submit]").tap(); await p.waitForTimeout(500);
check("age under 10 is rejected with a message", /between 10 and 100/.test(await p.getByRole("dialog").innerText()));
await age.fill(""); await p.getByRole("dialog").locator("form button[type=submit]").tap();
await p.waitForTimeout(2500);
check("signup with empty age works", await p.getByRole("dialog").count() === 0);
// The message box: a long message gets the full width, with the buttons in a row below it.
{
  const input = p.getByLabel("Message input");
  await input.fill("Give me 3 quick tips to stay focused while studying for exams");
  await p.waitForTimeout(400);
  const text = await input.boundingBox(), composer = await p.locator(".chat-composer").boundingBox(), sendBtn = await p.getByLabel("Send message").boundingBox();
  check("phone: long text uses most of the message box width", text.width > composer.width * 0.85, `${Math.round(text.width)} of ${Math.round(composer.width)}`);
  check("phone: the buttons sit below long text, inside the box", sendBtn.y >= text.y + text.height - 4 && sendBtn.y + sendBtn.height <= composer.y + composer.height + 1);
  await input.fill(""); await p.waitForTimeout(300);
  check("phone: an empty message box stays one row", Math.abs((await input.boundingBox()).y - (await p.getByLabel("Send message").boundingBox()).y) < 20);
}
// desktop keeps the circular reveal + autofocus
const d = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
await d.goto("http://localhost:5173/", { waitUntil: "networkidle" }); await d.waitForTimeout(1500);
const dr = await d.evaluate(() => new Promise((resolve) => { let saw = false; document.querySelector('[aria-label="Switch to light theme"]').click();
  const poll = () => { const c = document.documentElement.classList; if (c.contains("theme-reveal")) { saw = true; requestAnimationFrame(poll); } else resolve(saw); }; requestAnimationFrame(poll); }));
check("desktop: theme switch keeps the circular reveal", dr);
await d.locator(".auth-pill-login").click(); await d.waitForTimeout(500);
check("desktop: email field is focused in the login dialog", await d.evaluate(() => document.activeElement?.id === "login-email"));
check("no page errors", errs.length === 0, JSON.stringify(errs));
console.log(results.every(Boolean) ? "ALL FIX CHECKS PASSED" : "SOME FIX CHECKS FAILED");
await b.close();
