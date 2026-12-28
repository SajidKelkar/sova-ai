// Streamed replies in the browser: words appear while the reply is written, Stop, typing during a
// reply, failures, switching chats mid-reply and following the reply while it grows.
import { chromium, devices } from "playwright";
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch();
const errors = [];

async function signedInPage(opts = { viewport: { width: 1280, height: 820 } }) {
  const ctx = await b.newContext(opts);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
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
const waitDone = (page) => page.waitForFunction(() => !document.querySelector("[data-streaming]") && !document.querySelector('[aria-label="Stop replying"]'), null, { timeout: 30000 });

{
  const { ctx, page } = await signedInPage();

  // 1) The reply streams in
  await send(page, "longreply first question");
  const stopBtn = page.getByRole("button", { name: "Stop replying" });
  check("Stop button replaces Send while replying", await stopBtn.isVisible({ timeout: 3000 }).catch(() => false));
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
  check("phone: Stop button visible while replying", await page.getByRole("button", { name: "Stop replying" }).isVisible({ timeout: 3000 }).catch(() => false));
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
  check("thinking: Sova's avatar shows the turning ring", await page.locator(".assistant-avatar.is-thinking").isVisible({ timeout: 1500 }).catch(() => false));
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
  check("streamed text grows steadily (no big jumps)", Math.max(...jumps) < 160 && jumps.filter((j) => j > 0).length >= 10, jumps.join(","));
  await page.getByRole("button", { name: "Stop replying" }).click();
  await ctx.close();
}

// 7) A new chat shows in the sidebar at once; opening it mid-reply shows the reply live
{
  const { ctx, page } = await signedInPage();
  await send(page, "longreply sidebar check");
  await page.waitForTimeout(400);
  await page.locator("aside").getByRole("button", { name: /new chat/i }).first().click();
  await page.waitForTimeout(300);
  check("the new chat is in the sidebar while its reply is written", await page.locator("aside >> text=longreply sidebar check").count() === 1);
  await page.locator("aside >> text=longreply sidebar check").click();
  await page.waitForSelector("[data-streaming]", { timeout: 5000 }).catch(() => {});
  const before = (await page.evaluate(() => document.querySelector("[data-streaming] .assistant-message-content")?.textContent || "")).length;
  await sleep(800);
  const after = (await page.evaluate(() => document.querySelector("[data-streaming] .assistant-message-content")?.textContent || "")).length;
  check("opening it mid-reply shows the reply still streaming", after > before, `${before} -> ${after}`);
  check("its Stop button works there", await page.getByRole("button", { name: "Stop replying" }).isVisible());
  await page.getByRole("button", { name: "Stop replying" }).click();
  await page.waitForSelector("text=Stopped", { timeout: 5000 }).catch(() => {});
  check("Stop from the reopened chat keeps the partial reply", await page.locator("text=Stopped").count() === 1 && await page.locator(".user-message").count() === 1);

  // 8) The address bar follows the open chat; a refresh reopens it
  const url = page.url();
  check("the address shows the open chat (/c/<id>)", /\/c\/[a-f\d]{24}$/.test(url), url);
  await sleep(900);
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
  await page.waitForTimeout(400);
  check("Forward goes to the new chat again", new URL(page.url()).pathname === "/" && await page.locator(".user-message").count() === 0);

  // A chat that does not exist (deleted, or someone else's) falls back to a new chat
  await page.goto("http://localhost:5173/c/0123456789abcdef01234567", { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  check("an unknown chat address opens a new chat instead", new URL(page.url()).pathname === "/" && await page.locator("[role=alert]").count() === 0, page.url());
  await ctx.close();
}

check("no page errors", errors.length === 0, errors.join(" | "));
console.log(results.every(Boolean) ? "ALL CHAT STREAM UI CHECKS PASSED" : "SOME CHAT STREAM UI CHECKS FAILED");
await b.close();
