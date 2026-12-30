// Streamed replies in the browser: words appear while the reply is written, Stop, typing during a
// reply, failures, switching chats mid-reply and following the reply while it grows.
import { chromium, devices } from "playwright";
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// With a GPU (Windows here, like real users' browsers) the page paints at 60 fps. Machines without one
// (GitHub's Linux runners) draw the blurred background on the CPU at only a few frames per second, so
// the smoothness check is only meaningful with a GPU.
const HAS_GPU = process.platform === "win32";
const b = await chromium.launch(HAS_GPU ? { args: ["--enable-gpu", "--use-angle=d3d11", "--ignore-gpu-blocklist"] } : {});
const errors = [];

async function signedInPage(opts = { viewport: { width: 1280, height: 820 } }) {
  const ctx = await b.newContext(opts);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  // Anything the Content Security Policy blocks shows up as a console error and fails the suite.
  page.on("console", (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) errors.push("CSP: " + m.text()); });
  // SLOW_CPU=4 runs the page 4x slower, like a small CI machine, to find timing-dependent checks.
  if (Number(process.env.SLOW_CPU) > 1) {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.SLOW_CPU) });
  }
  await page.goto("http://localhost:5173/", { waitUntil: "networkidle" });
  await page.locator(".auth-pill-signup").click();
  await page.fill("#signup-name", "Stream UI");
  await page.fill("#signup-email", `streamui${Date.now()}${Math.random().toString(36).slice(2, 6)}@test.com`);
  await page.fill("#signup-password", "Str0ng!Passw0rd");
  await page.getByRole("dialog").locator("form button[type=submit]").click();
  await page.waitForSelector("aside >> text=New Chat");
  return { ctx, page };
}
const box = (page) => page.getByLabel("Message input");
const send = async (page, text) => { await box(page).fill(text); await box(page).press("Enter"); };
const replies = (page) => page.locator(".assistant-message-content");
const lastReplyText = (page) => replies(page).last().innerText().catch(() => "");
// isVisible() never waits, so checks that something appears use this instead.
const appears = (locator, timeout = 5000) => locator.first().waitFor({ state: "visible", timeout }).then(() => true, () => false);
// Retries a check until it is true or the time is up (slow CI machines need longer than a fixed pause).
const eventually = async (fn, timeout = 10000) => { const end = Date.now() + timeout; for (;;) { try { if (await fn()) return true; } catch {} if (Date.now() > end) return false; await sleep(150); } };
const waitDone = (page) => page.waitForFunction(() => !document.querySelector("[data-streaming]") && !document.querySelector('[aria-label="Stop replying"]'), null, { timeout: 30000 });

{
  const { ctx, page } = await signedInPage();

  // 1) The reply streams in
  await send(page, "longreply first question");
  const stopBtn = page.getByRole("button", { name: "Stop replying" });
  check("Stop button replaces Send while replying", await appears(stopBtn));
  await page.waitForFunction(() => (document.querySelector(".assistant-message-content")?.textContent || "").length > 20, null, { timeout: 8000 });
  const early = (await lastReplyText(page)).length;
  await sleep(700);
  const later = (await lastReplyText(page)).length;
  check("the reply grows while it is written", later > early && early > 0, `${early} -> ${later}`);
  check("a caret shows while writing", await page.locator("[data-streaming]").count() === 1);
  check("the Copy button waits until the reply is done", await page.locator("[data-streaming]").count() === 1 && await page.locator("[data-streaming] .msg-actions").count() === 0);

  // Typing the next message during a reply
  await box(page).fill("typed while it replies");
  check("you can type while Sova replies", (await box(page).inputValue()) === "typed while it replies" && await box(page).isEnabled());
  await box(page).press("Enter");
  check("Enter does not send during a reply", (await box(page).inputValue()) === "typed while it replies" && await page.locator(".user-message").count() === 1);

  // Following the reply as it grows
  const atBottom = await page.evaluate(() => { const l = document.querySelector(".overscroll-contain"); return l.scrollHeight - l.scrollTop - l.clientHeight < 80; });
  check("the view follows the reply while it grows", atBottom);

  // 2) Stop keeps the partial reply
  await stopBtn.click();
  await page.waitForSelector("text=Stopped", { timeout: 5000 }).catch(() => {});
  const stoppedText = await lastReplyText(page);
  check("Stop ends the reply and marks it 'Stopped'", await page.locator("text=Stopped").count() === 1 && await page.locator("[data-streaming]").count() === 0, stoppedText.slice(0, 80));
  check("the partial text stays on screen", stoppedText.length > 20 && !/Tip: type a message/.test(stoppedText), String(stoppedText.length));
  check("Send is back after Stop", await page.getByRole("button", { name: "Send message" }).isVisible());
  check("the typed draft is kept", (await box(page).inputValue()) === "typed while it replies");
  await sleep(1200);
  check("the stopped chat appears in the sidebar", await page.locator("aside >> text=longreply first question").count() === 1);

  // The draft can be sent right after Stop
  await box(page).press("Enter");
  await waitDone(page);
  check("sending right after Stop works", (await lastReplyText(page)).includes("typed while it replies"));
  check("follow-up buttons appear after a finished reply", await page.getByRole("group", { name: "Follow-up suggestions" }).isVisible());
  check("Copy appears on the finished reply", await page.locator(".msg-actions").last().getByRole("button", { name: "Copy" }).isVisible());

  // After reload the stopped partial reply is part of the saved chat
  await page.reload({ waitUntil: "networkidle" });
  await page.locator("aside >> text=longreply first question").click();
  await page.waitForFunction(() => document.querySelectorAll(".assistant-message-content").length >= 2, null, { timeout: 8000 }).catch(() => {});
  // Compared without Markdown symbols: right after a reload the reply may still show as plain text
  // for a moment while the formatter loads.
  const plain = (s) => s.replace(/[*`>#|]/g, "").replace(/\s+/g, " ").trim();
  const savedFirst = await replies(page).first().innerText();
  check("the stopped reply was saved as shown", plain(savedFirst).startsWith(plain(stoppedText).slice(0, 40)), `${savedFirst.slice(0, 60)} | ${stoppedText.slice(0, 60)}`);

  // 3) A failure halfway: nothing is kept, the message goes back in the box
  const before = await page.locator(".user-message").count();
  await send(page, "stream-fail please");
  await page.waitForSelector("[role=alert]", { timeout: 10000 }).catch(() => {});
  check("a failed reply shows an error", await page.locator("[role=alert]").count() === 1);
  check("the failed exchange is removed", await page.locator(".user-message").count() === before && !(await page.locator("[data-streaming]").count()));
  check("the message is back in the box", (await box(page).inputValue()) === "stream-fail please");

  // 4) Switching chats while a reply is written
  await box(page).fill("");
  await send(page, "longreply background question");
  await page.waitForFunction(() => (Array.from(document.querySelectorAll(".assistant-message-content")).at(-1)?.textContent || "").length > 10, null, { timeout: 8000 });
  await page.getByRole("button", { name: /new chat/i }).first().click();
  check("a new chat is not blocked by the reply in the other chat", await page.getByRole("button", { name: "Send message" }).isVisible() && await page.getByRole("button", { name: "Stop replying" }).count() === 0);
  // Open the chat again while its reply is still being written: once the reply is complete the
  // chat reloads by itself and shows it.
  await sleep(1000);
  await page.locator("aside >> text=longreply first question").click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll(".user-message")).some((m) => m.textContent.includes("longreply background question")), null, { timeout: 25000 }).catch(() => {});
  const all = await page.locator(".user-message").allInnerTexts();
  check("the background reply was saved in its chat", all.some((t) => t.includes("longreply background question")), all.join(" | "));
  await ctx.close();
}

// 5) First message of a new chat streams and the chat gets its id (phone)
{
  const { ctx, page } = await signedInPage(devices["Pixel 7"]);
  await box(page).fill("Phone stream test");
  await page.getByRole("button", { name: "Send message" }).click();
  check("phone: Stop button visible while replying", await appears(page.getByRole("button", { name: "Stop replying" })));
  check("phone: the message box uses 16px text (iPhones do not zoom in when it is tapped)", (await box(page).evaluate((el) => parseFloat(getComputedStyle(el).fontSize))) >= 16);
  const looseHover = await page.evaluate(() => { const loose = []; const walk = (rules, inHover) => { for (const r of rules) { if (r.media) walk(r.cssRules, inHover || /hover:\s*hover/.test(r.media.mediaText)); else if (r.cssRules && !r.selectorText) walk(r.cssRules, inHover); else if (!inHover && (r.selectorText || "").includes(":hover")) loose.push(r.selectorText); } }; for (const sheet of document.styleSheets) { const own = Boolean(sheet.href && sheet.href.startsWith(location.origin)); /* Sova's CSS is a file; inline sheets come from Google's button */ if (!own) continue; try { walk(sheet.cssRules, false); } catch {} } return { canHover: matchMedia("(hover: hover)").matches, loose }; });
  check("phone: hover styles are off on touch screens", !looseHover.canHover && looseHover.loose.length === 0, JSON.stringify(looseHover));
  await waitDone(page);
  check("phone: the reply is complete", /Tip: type a message/.test(await lastReplyText(page)));
  await box(page).fill("second on phone");
  await page.getByRole("button", { name: "Send message" }).click();
  await waitDone(page);
  check("phone: the second message continues the same chat", /Messages in context: 3/.test(await lastReplyText(page)), (await lastReplyText(page)).slice(0, 160));
  await ctx.close();
}

// 6) Suggestions only where they help, the thinking animation, and the buttons under replies
{
  const { ctx, page } = await signedInPage();
  await send(page, "hello");
  check("thinking: Sova's avatar shows the turning ring", await appears(page.locator(".assistant-avatar.is-thinking")));
  check("thinking: the label says Thinking", /Thinking/.test(await page.getByRole("status", { name: "Sova is thinking" }).innerText().catch(() => "")));
  await waitDone(page);
  check("a short greeting reply gets no follow-up suggestions", (await lastReplyText(page)).includes("How can I help") && await page.getByRole("group", { name: "Follow-up suggestions" }).count() === 0);
  check("buttons under a reply: Copy and Read aloud only (no Quote)", await page.locator(".msg-actions").last().getByRole("button").count() <= 2 && await page.getByLabel("Quote this reply").count() === 0);

  await send(page, "longreply explain everything");
  await waitDone(page);
  const chips = await page.getByRole("group", { name: "Follow-up suggestions" }).getByRole("button").allInnerTexts();
  check("a long reply offers 'Make it shorter'", chips.includes("Make it shorter"), chips.join(", "));
  check("the newest reply shows its buttons without hovering", await page.locator(".msg-actions").last().evaluate((el) => getComputedStyle(el).opacity === "1"));

  // Smoothness: while a long reply streams, the text grows in small steps, never in big jumps.
  await send(page, "longreply smooth please");
  await page.waitForFunction(() => (document.querySelector("[data-streaming] .assistant-message-content")?.textContent || "").length > 30, null, { timeout: 8000 });
  const streamingText = () => page.evaluate(() => document.querySelector("[data-streaming] .assistant-message-content")?.textContent || "");
  const lengths = [];
  for (let i = 0; i < 25; i += 1) { lengths.push((await streamingText()).length); await sleep(40); }
  const jumps = lengths.slice(1).map((n, i) => n - lengths[i]);
  const steady = Math.max(...jumps) < 400 && jumps.filter((j) => j > 0).length >= 10;
  if (HAS_GPU) check("streamed text grows steadily (no big jumps)", steady, jumps.join(","));
  else console.log(`INFO no GPU on this machine, smoothness not checked (text growth per sample: ${jumps.join(",")})`);
  await page.getByRole("button", { name: "Stop replying" }).click();
  await ctx.close();
}

// 7) A new chat shows in the sidebar at once; opening it mid-reply shows the reply live
{
  const { ctx, page } = await signedInPage();
  await send(page, "longreply sidebar check");
  await appears(page.locator(".assistant-avatar.is-thinking"));
  await page.locator("aside").getByRole("button", { name: /new chat/i }).first().click();
  check("the new chat is in the sidebar while its reply is written", await appears(page.locator("aside >> text=longreply sidebar check")));
  await page.locator("aside >> text=longreply sidebar check").click();
  // Measure once the first words are there (before that it shows the thinking animation).
  const streamedLength = () => page.evaluate(() => (document.querySelector("[data-streaming] .assistant-message-content")?.textContent || "").length);
  await eventually(async () => (await streamedLength()) > 20, 15000);
  const before = await streamedLength();
  await sleep(800);
  const after = await streamedLength();
  check("opening it mid-reply shows the reply still streaming", after > before, `${before} -> ${after}`);
  check("its Stop button works there", await appears(page.getByRole("button", { name: "Stop replying" })));
  await page.getByRole("button", { name: "Stop replying" }).click();
  await page.waitForSelector("text=Stopped", { timeout: 5000 }).catch(() => {});
  check("Stop from the reopened chat keeps the partial reply", await page.locator("text=Stopped").count() === 1 && await page.locator(".user-message").count() === 1);

  // 8) The address bar follows the open chat; a refresh reopens it
  const url = page.url();
  check("the address shows the open chat (/c/<id>)", /\/c\/[a-f\d]{24}$/.test(url), url);
  // The server saves the stopped reply just after the connection closes: wait until it has.
  const chatIdInUrl = url.split("/c/")[1];
  await eventually(() => page.evaluate(async (id) => {
    const res = await fetch(`http://localhost:3000/api/message/${id}`, { credentials: "include" });
    return res.ok && ((await res.json()).msg || []).length === 2;
  }, chatIdInUrl));
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.querySelectorAll(".user-message").length >= 1, null, { timeout: 10000 }).catch(() => {});
  check("after a refresh the same chat is open", page.url() === url && /longreply sidebar check/.test(await page.locator(".user-message").first().innerText().catch(() => "")), page.url());
  check("...with its saved reply", (await replies(page).count()) === 1);

  // Back and Forward move between chats
  await page.locator("aside").getByRole("button", { name: /new chat/i }).first().click();
  await page.waitForTimeout(300);
  check("New chat goes to /", new URL(page.url()).pathname === "/", page.url());
  await page.goBack();
  await page.waitForFunction(() => document.querySelectorAll(".user-message").length >= 1, null, { timeout: 8000 }).catch(() => {});
  check("Back returns to the previous chat", page.url() === url && await page.locator(".user-message").count() === 1, page.url());
  await page.goForward();
  check("Forward goes to the new chat again", await eventually(async () => new URL(page.url()).pathname === "/" && await page.locator(".user-message").count() === 0, 5000));

  // A chat that does not exist (deleted, or someone else's) falls back to a new chat
  await page.goto("http://localhost:5173/c/0123456789abcdef01234567", { waitUntil: "networkidle" });
  check("an unknown chat address opens a new chat instead", await eventually(() => new URL(page.url()).pathname === "/") && await page.locator("[role=alert]").count() === 0, page.url());
  await ctx.close();
}

// 9) Web search: progress, sources, the switch
{
  const { ctx, page } = await signedInPage();
  await send(page, "what is the latest news today");
  const status = page.getByRole("status", { name: "Sova is thinking" });
  check("search: the thinking label says Searching the web", await eventually(async () => /Searching the web|Reading \d sources?/.test(await status.innerText().catch(() => "")), 5000));
  await waitDone(page);
  const chips = page.locator("[aria-label=Sources] a");
  check("search: numbered source chips under the reply", (await chips.count()) === 2 && /1\s*news\.example\.com/.test(await chips.first().innerText()), String(await chips.count()));
  check("search: links open safely in a new tab", (await chips.first().getAttribute("target")) === "_blank" && /noopener/.test(await chips.first().getAttribute("rel")) && /noreferrer/.test(await chips.first().getAttribute("rel")));
  check("search: the insecure http result is never shown", await page.locator("a[href^='http://']").count() === 0);
  const badge = page.locator(".assistant-message-content a.citation").first();
  check("citations show as numbered badges linking to the source", (await badge.innerText().catch(() => "")) === "1" && (await badge.getAttribute("href")) === "https://news.example.com/today");
  check("no raw [1] markers left in the text", !/\[\d\]/.test(await replies(page).last().innerText()));
  await page.reload({ waitUntil: "networkidle" });
  check("search: sources are still there after a refresh", await appears(page.locator("[aria-label=Sources] a").first(), 8000));

  await send(page, "explain recursion simply");
  await waitDone(page);
  check("an ordinary question shows no sources", await page.locator("[aria-label=Sources]").count() === 1);

  const toggle = page.getByRole("button", { name: "Search the web" });
  await toggle.click();
  check("the Search the web switch turns on", (await toggle.getAttribute("aria-pressed")) === "true");
  await send(page, "hello there");
  check("...and turns itself off after sending", (await toggle.getAttribute("aria-pressed")) === "false");
  await waitDone(page);
  check("with the switch on, even a greeting gets sources", await page.locator("[aria-label=Sources]").count() === 2);
  await ctx.close();
}

// 10) Going back to a chat is instant (cached), and pointing at a chat preloads it
{
  const { ctx, page } = await signedInPage();
  await send(page, "first chat question");
  await waitDone(page);
  await page.locator("aside").getByRole("button", { name: /new chat/i }).first().click();
  await send(page, "second chat question");
  await waitDone(page);
  // From now on the server answers chat loads slowly.
  await page.route(/\/api\/message\/[a-f\d]{24}$/, async (route) => { if (route.request().method() === "GET") await sleep(2500); route.continue().catch(() => {}); });
  const t0 = Date.now();
  await page.locator("aside >> text=first chat question").click();
  const shown = await eventually(async () => /first chat question/.test(await page.locator(".user-message").first().innerText().catch(() => "")), 2000);
  check("a chat opened before shows at once, even with a slow server", shown && Date.now() - t0 < 1500, `${Date.now() - t0}ms`);
  await sleep(3000); // the quiet background refresh finishes
  check("...and the background refresh does not change or duplicate it", await page.locator(".user-message").count() === 1 && await replies(page).count() === 1);

  // A chat never opened in this tab: pointing at it starts loading it.
  await page.unroute(/\/api\/message\/[a-f\d]{24}$/);
  await page.reload({ waitUntil: "networkidle" });
  let prefetched = false;
  page.on("request", (r) => { if (r.method() === "GET" && /\/api\/message\/[a-f\d]{24}$/.test(r.url())) prefetched = true; });
  await page.locator("aside >> text=second chat question").hover();
  check("pointing at a chat starts loading it before the click", await eventually(() => prefetched, 3000));
  await ctx.close();
}

// 10b) Weather: "Checking the live weather", then a link to the live forecast
{
  const { ctx, page } = await signedInPage();
  await send(page, "will it rain tomorrow in Mumbai?");
  const status = page.getByRole("status", { name: "Sova is thinking" });
  check("weather: the label says it is checking the live weather", await eventually(async () => /Checking the live weather/.test(await status.innerText().catch(() => "")), 5000));
  await waitDone(page);
  const chip = page.locator("[aria-label=Sources] a").first();
  check("weather: the source opens the live forecast", (await chip.getAttribute("href"))?.startsWith("https://www.google.com/search?q=weather%20Mumbai") && /google\.com/.test(await chip.innerText()));
  await ctx.close();
}

// 11) Images in replies are links, never loaded automatically
{
  const { ctx, page } = await signedInPage();
  let imageRequested = false;
  page.on("request", (r) => { if (r.url().includes("evil.example")) imageRequested = true; });
  await send(page, "showimage please");
  await waitDone(page);
  check("an image in a reply is not loaded", !imageRequested && await page.locator(".assistant-message-content img").count() === 0);
  check("...it is shown as a link instead", await page.locator('.assistant-message-content a[href^="https://evil.example"]').count() === 1);
  check("the page has a Content Security Policy", (await page.locator('meta[http-equiv="Content-Security-Policy"]').count()) === 1);
  // A question and its answer separated by a single line break must stay on separate lines.
  await send(page, "qnareply please");
  await waitDone(page);
  const qna = page.locator(".assistant-message-content p", { hasText: "Q1." }).last();
  const qnaBox = await qna.boundingBox();
  const lineHeight = await qna.evaluate((p) => parseFloat(getComputedStyle(p).lineHeight));
  check("a question and its answer show on separate lines", !!qnaBox && qnaBox.height > lineHeight * 1.5, `height ${qnaBox?.height}, line ${lineHeight}`);
  check("section headings get a divider line", await page.locator(".assistant-message-content h2").last().evaluate((h) => getComputedStyle(h).borderBottomStyle === "solid"));
  await ctx.close();
}

check("no page errors", errors.length === 0, errors.join(" | "));
console.log(results.every(Boolean) ? "ALL CHAT STREAM UI CHECKS PASSED" : "SOME CHAT STREAM UI CHECKS FAILED");
await b.close();
