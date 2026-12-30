// End-to-end UI checks for the monochrome redesign, landing page and new chat features.
import { chromium } from "playwright";
import fs from "node:fs";
fs.mkdirSync("shots", { recursive: true });

let failures = 0;
const check = (name, cond, extra = "") => {
    console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  -> " + extra}`);
    if (!cond) failures++;
};

const browser = await chromium.launch();
const errors = [];

async function newPage(opts = {}) {
    const ctx = await browser.newContext(opts.mobile
        ? { viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, acceptDownloads: true }
        : { viewport: { width: 1280, height: 800 }, acceptDownloads: true });
    if (opts.theme) await ctx.addInitScript((t) => localStorage.getItem("sova-theme") || localStorage.setItem("sova-theme", t), opts.theme);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
    page.on("console", (m) => { if (m.type() === "error" && !/401|429|503|409/.test(m.text())) errors.push("CONSOLE " + m.text()); });
    await page.goto("http://localhost:5173", { waitUntil: "networkidle" });
    return page;
}

// Lists elements whose colors have a visible hue (anything beyond grey/black/white).
const findColorful = (page) => page.evaluate(() => {
    const TOLERANCE = 14;
    const hueOf = (value) => {
        const matches = [...value.matchAll(/rgba?\(\s*(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)(?:[,\s/]+([\d.]+%?))?\s*\)/g)];
        let worst = 0;
        for (const m of matches) {
            const alpha = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
            if (alpha < 0.02) continue;
            const [r, g, b] = [m[1], m[2], m[3]].map(Number);
            worst = Math.max(worst, Math.max(r, g, b) - Math.min(r, g, b));
        }
        return worst;
    };
    const props = ["color", "backgroundColor", "borderTopColor", "borderBottomColor", "borderLeftColor", "borderRightColor", "fill", "stroke", "backgroundImage", "boxShadow", "textDecorationColor", "caretColor"];
    const found = [];
    for (const el of document.body.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        for (const prop of props) {
            const v = cs[prop];
            if (!v || v === "none") continue;
            // Colors of invisible borders do not count.
            if (prop.startsWith("border") && cs[prop.replace("Color", "Style")] === "none") continue;
            if (prop.startsWith("border") && parseFloat(cs[prop.replace("Color", "Width")]) === 0) continue;
            if (hueOf(v) > TOLERANCE) { found.push(`${el.tagName.toLowerCase()}.${String(el.className).toString().slice(0, 40)} ${prop}=${v.slice(0, 60)}`); break; }
        }
    }
    return found.slice(0, 6);
});

const send = async (page, text) => {
    const box = page.getByLabel("Message input");
    await box.fill(text);
    await box.press("Enter");
};
const waitReply = (page, n) => page.waitForFunction((c) => document.querySelectorAll(".assistant-message-content").length >= c, n, { timeout: 40000 });
const waitTypingDone = (page) => page.waitForFunction(() => !document.querySelector("[data-streaming]"), null, { timeout: 15000 });

try {
    // =============== OPENS STRAIGHT INTO THE CHAT (signed out) ===============
    let page = await newPage();
    check("dark theme is the default", await page.evaluate(() => document.documentElement.classList.contains("dark")));
    check("no landing page: the chat opens directly", await page.locator(".landing").count() === 0 && await page.getByLabel("Message input").count() === 1);
    check("message box is focused on load", await page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Message input"));
    check("message box is centered under the greeting", (await page.getByLabel("Message input").boundingBox()).y < 480, JSON.stringify(await page.getByLabel("Message input").boundingBox()));
    check("tab title is general", /Chat Assistant/.test(await page.title()), await page.title());
    check("no coder wording", !/(Write some code|Debug an issue|copilot)/i.test(await page.content()));
    check("greeting shown", await page.getByRole("heading", { level: 1 }).count() === 1);
    check("4 suggestion cards", await page.locator(".suggestion-card").count() === 4);
    const cardH = await page.locator(".suggestion-card").first().evaluate((el) => el.getBoundingClientRect().height);
    check("suggestion cards are compact (under 64px)", cardH < 64, String(cardH));
    check("guest sidebar invites signing in", await page.getByText("Sign in to keep your conversations here").count() === 1);
    check("sidebar has NO search", await page.getByLabel(/Search chats/).count() === 0);
    await page.waitForTimeout(1200);
    const g1 = await findColorful(page);
    check("guest chat (dark) is strictly grey/black", g1.length === 0, g1.join(" | "));
    await page.screenshot({ path: "shots/v3-guest.png" });
    check("no keyboard shortcut hints are shown", !/Ctrl|âŒ˜|Enter to send|to start typing|quick actions/.test(await page.locator("body").innerText()), (await page.locator("body").innerText()).slice(0, 200));
    check("theme toggle lives in the page header", await page.locator("header").getByLabel(/Switch to light theme/).count() === 1);
    check("guests: sidebar is hidden on load", await page.locator("aside").evaluate((el) => el.parentElement.getBoundingClientRect().width < 2 || getComputedStyle(el).visibility === "hidden"));
    check("guests: header shows Log in and Sign up", await page.locator(".auth-pill-login").isVisible() && await page.locator(".auth-pill-signup").isVisible());
    check("guests: no sidebar toggle", !(await page.getByLabel("Toggle sidebar").isVisible()));
    await page.setViewportSize({ width: 900, height: 700 });
    await page.waitForTimeout(500);
    check("guests: sidebar stays hidden at 900px", await page.locator("aside").evaluate((el) => el.parentElement.getBoundingClientRect().width < 2 || getComputedStyle(el).visibility === "hidden"));
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(400);

    // a card fills the box
    await page.locator(".suggestion-card").first().click();
    await page.waitForTimeout(300);
    check("clicking a card fills the message box", (await page.getByLabel("Message input").inputValue()).length > 10);
    await page.getByLabel("Message input").fill("");

    // long pasted text: the text takes the full width and the buttons move to a row below it
    const typing = page.getByLabel("Message input");
    await typing.fill("hi");
    await page.waitForTimeout(350);
    const shortBox = await typing.boundingBox();
    const micShort = await page.getByLabel("Start voice input").boundingBox();
    const sendShort = await page.getByLabel("Send message").boundingBox();
    check("short text: voice and send buttons sit side by side", Math.abs(micShort.y - sendShort.y) < 4 && micShort.x < sendShort.x, JSON.stringify({ micShort, sendShort }));
    await typing.fill(Array.from({ length: 40 }, (_, i) => `pasted line number ${i + 1}`).join("\n"));
    await page.waitForTimeout(500);
    const longBox = await typing.boundingBox();
    const micLong = await page.getByLabel("Start voice input").boundingBox();
    const sendLong = await page.getByLabel("Send message").boundingBox();
    check("long text: the buttons sit in one row below the text (not stacked)", Math.abs(micLong.y - sendLong.y) < 4 && micLong.x < sendLong.x && micLong.y >= longBox.y + longBox.height - 4, JSON.stringify({ micLong, sendLong, longBox }));
    check("long text: the text area is wider", longBox.width > shortBox.width + 30, `${shortBox.width} -> ${longBox.width}`);
    check("long text: the text area is taller", longBox.height > 150, String(longBox.height));
    check("long text: the buttons stay inside the box", sendLong.y + sendLong.height <= (await page.locator(".chat-composer").boundingBox()).y + (await page.locator(".chat-composer").boundingBox()).height + 1);
    await typing.fill("short again");
    await page.waitForTimeout(400);
    const micBack = await page.getByLabel("Start voice input").boundingBox();
    const sendBack = await page.getByLabel("Send message").boundingBox();
    check("short text again: buttons return to side by side", Math.abs(micBack.y - sendBack.y) < 4, JSON.stringify({ micBack, sendBack }));
    await typing.fill("");
    await page.waitForTimeout(300);
    // theme
    await page.getByLabel("Switch to light theme").click();
    await page.waitForTimeout(600);
    check("light theme toggle works", await page.evaluate(() => !document.documentElement.classList.contains("dark")));
    const g2 = await findColorful(page);
    check("guest chat (light) is strictly grey/black", g2.length === 0, g2.join(" | "));
    await page.getByLabel("Switch to dark theme").click();
    await page.waitForTimeout(500);

    // typing as a guest: sending asks to sign in, closing the dialog keeps the text
    const email = `v3${Date.now()}@test.com`;
    const draft = "Plan a relaxed 3-day trip to Goa";
    await send(page, draft);
    check("sending as a guest opens the login dialog", await page.getByRole("dialog").count() === 1);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    check("closing the dialog gives the text back", (await page.getByLabel("Message input").inputValue()) === draft, await page.getByLabel("Message input").inputValue());

    // ...and signing up sends it automatically
    await page.getByLabel("Message input").press("Enter");
    await page.getByRole("dialog").getByRole("button", { name: "Sign up" }).click();
    await page.fill("#signup-name", "Priya Sharma");
    await page.fill("#signup-email", email);
    await page.fill("#signup-password", "Str0ng!Passw0rd");
    await page.getByRole("dialog").locator("form button[type=submit]").click();
    await page.waitForSelector(".user-message", { timeout: 20000 });
    check("message typed before signing up is sent automatically", /Goa/.test(await page.locator(".user-message").first().innerText()));
    await waitReply(page, 1);
    await waitTypingDone(page);
    await page.waitForSelector(".assistant-message-content .hljs-keyword", { timeout: 15000 });
    // =============== signed-in chat view ===============
    await page.waitForTimeout(500);
    check("after signup: sidebar appears", await page.locator("aside").evaluate((el) => el.getBoundingClientRect().width > 250 && el.getBoundingClientRect().left >= 0));
    check("after signup: Log in / Sign up pill is gone", await page.locator(".auth-pill").count() === 0);
    check("reply has table and code", await page.locator(".assistant-message-content table").count() === 1 && await page.locator(".assistant-message-content pre").count() === 1);
    const kwWeight = await page.locator(".assistant-message-content .hljs-keyword").first().evaluate((el) => getComputedStyle(el).fontWeight);
    check("syntax highlighting is greyscale (weight, not hue)", Number(kwWeight) >= 600, kwWeight);
    check("sidebar has NO search", await page.getByLabel(/Search chats/).count() === 0 && await page.getByPlaceholder(/Search chats/).count() === 0);
    check("sidebar groups under Today", await page.locator("aside >> text=Today").count() === 1);
    check("tab title shows chat name", /Goa/.test(await page.title()), await page.title());

    // follow-up chips
    await page.waitForSelector("[aria-label='Follow-up suggestions'] button", { timeout: 8000 });
    check("follow-up suggestions appear under the reply", await page.locator("[aria-label='Follow-up suggestions'] button").count() >= 3);
    check("a reply with code offers to walk through the code", await page.getByRole("button", { name: "Walk me through the code" }).count() === 1);
    await page.getByRole("button", { name: "Explain simpler" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".user-message").length >= 2, null, { timeout: 15000 });
    check("tapping a follow-up sends it", /simpler/.test(await page.locator(".user-message").nth(1).innerText()));
    await waitReply(page, 2);
    await waitTypingDone(page);

    // the Quote button is gone; replies offer Copy and Read aloud
    check("no Quote button any more", await page.getByLabel("Quote this reply").count() === 0);
    check("replies have a Copy button", await page.locator(".msg-actions").last().getByRole("button", { name: "Copy" }).count() === 1);

    // edit and resend
    await page.locator(".user-message").first().hover();
    await page.getByLabel("Edit and send again").first().click();
    await page.waitForTimeout(300);
    check("Edit puts the message back in the box", /Goa/.test(await page.getByLabel("Message input").inputValue()));
    await page.getByLabel("Message input").fill("");

    // each chat keeps its own unsent text
    const input = page.getByLabel("Message input");
    const goaChat = page.locator("aside").getByText(/Goa/).first();
    await input.fill("draft for the Goa chat");
    await page.locator("aside").getByRole("button", { name: /new chat/i }).first().click();
    await page.waitForTimeout(300);
    check("a draft does not follow you into a new chat", (await input.inputValue()) === "", await input.inputValue());
    await input.fill("draft for the new chat");
    await goaChat.click();
    await page.waitForTimeout(500);
    check("going back to a chat brings back its own draft", (await input.inputValue()) === "draft for the Goa chat", await input.inputValue());
    await page.locator("aside").getByRole("button", { name: /new chat/i }).first().click();
    await page.waitForTimeout(300);
    check("the new chat kept its own draft too", (await input.inputValue()) === "draft for the new chat", await input.inputValue());
    await input.fill("");

    // a chat's draft survives a page refresh
    await goaChat.click();
    await page.waitForTimeout(500);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector("[aria-label='Message input']");
    await page.waitForFunction(() => document.querySelectorAll(".user-message").length > 0, null, { timeout: 10000 }).catch(() => {});
    check("after a refresh the same chat is open again", /Goa/.test(await page.locator(".user-message").first().innerText().catch(() => "")));
    check("unsent draft survives a reload", (await input.inputValue()) === "draft for the Goa chat", await input.inputValue());
    await input.fill("");
    await page.locator("aside").getByRole("button", { name: /new chat/i }).first().click();
    await page.waitForTimeout(300);

    // ArrowUp recalls the last sent message
    await page.getByLabel("Message input").focus();
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(300);
    check("ArrowUp recalls the last message you typed", /Goa/.test(await page.getByLabel("Message input").inputValue()), await page.getByLabel("Message input").inputValue());
    await page.getByLabel("Message input").fill("");

    // reopen the chat (the reload above closed it)
    await page.locator("aside button:has(span.truncate)").first().click();
    await page.waitForSelector(".markdown-body", { timeout: 15000 });
    await page.waitForTimeout(500);

    // text size + no accent picker
    await page.getByRole("button", { name: /Priya/ }).click();
    check("account menu has no accent colors", await page.getByLabel(/accent/i).count() === 0);
    const usage = await page.getByRole("progressbar", { name: "Usage" }).getAttribute("aria-valuenow");
    check("usage meter present", Number(usage) >= 1, usage);
    await page.screenshot({ path: "shots/v2-menu.png" });
    const mono3 = await findColorful(page);
    check("chat view + menu are strictly grey/black", mono3.length === 0, mono3.join(" | "));
    // text size now lives in Settings > General
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await page.getByLabel("Large text").click();
    check("text size changes", await page.evaluate(() => document.documentElement.dataset.textSize === "large"));
    const lgFont = await page.locator(".markdown-body").first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    await page.getByLabel("Small text").click();
    const smFont = await page.locator(".markdown-body").first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    check("large text is bigger than small text", lgFont > smFont + 2, `${lgFont} vs ${smFont}`);
    await page.getByLabel("Medium text").click();
    const monoSettings = await findColorful(page);
    check("settings are strictly grey/black", monoSettings.length === 0, monoSettings.join(" | "));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // quick actions palette still available on the keyboard, but not in the sidebar
    await page.keyboard.press("Control+k");
    check("Ctrl+K quick actions menu opens", await page.getByRole("dialog", { name: "Command menu" }).count() === 1);
    const mono4 = await findColorful(page);
    check("quick actions menu is strictly grey/black", mono4.length === 0, mono4.join(" | "));
    await page.keyboard.press("Escape");

    // sidebar collapse is animated and remembered
    await page.getByLabel("Toggle sidebar").click();
    await page.waitForFunction(() => { const a = document.querySelector("aside"); return a.parentElement.getBoundingClientRect().width < 2 && getComputedStyle(a.parentElement).visibility === "hidden"; }, null, { timeout: 1500 }).catch(() => {});
    const collapsed = await page.locator("aside").evaluate((el) => {
        const wrap = el.parentElement; const cs = getComputedStyle(wrap);
        return { width: wrap.getBoundingClientRect().width, visibility: cs.visibility };
    });
    check("sidebar collapses smoothly to zero width", collapsed.width < 2 && collapsed.visibility === "hidden", JSON.stringify(collapsed));
    check("a collapsed sidebar offers a new-chat button in the header", await page.getByLabel("Start a new chat").count() === 1);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector("[aria-label='Message input']");
    await page.waitForTimeout(600);
    check("sidebar is open again whenever the page loads", await page.locator("aside").evaluate((el) => el.parentElement.getBoundingClientRect().width > 250));

    // welcome screen (new chat)
    await page.getByRole("button", { name: "New Chat" }).first().click();
    await page.waitForSelector(".suggestion-card");
    await page.waitForTimeout(1200);
    check("welcome greeting uses first name", /Priya/.test(await page.getByRole("heading", { level: 1 }).innerText()));
    const cardHeight = await page.locator(".suggestion-card").first().evaluate((el) => el.getBoundingClientRect().height);
    check("suggestion cards are compact (under 64px tall)", cardHeight < 64, String(cardHeight));
    check("4 compact cards", await page.locator(".suggestion-card").count() === 4);
    await page.screenshot({ path: "shots/v2-welcome.png" });
    const mono5 = await findColorful(page);
    check("welcome screen is strictly grey/black", mono5.length === 0, mono5.join(" | "));

    // =============== failure + limit messages stay neutral and helpful ===============
    await send(page, "this will fail please");
    await page.waitForSelector("[role=alert]", { timeout: 20000 });
    check("failure shows a banner", /busy/.test(await page.locator("[role=alert]").first().innerText()));
    check("failed text restored in the box", (await page.getByLabel("Message input").inputValue()).includes("this will fail"));
    const mono6 = await findColorful(page);
    check("error banner is strictly grey/black", mono6.length === 0, mono6.join(" | "));
    await page.getByLabel("Dismiss message").click();
    await page.getByLabel("Message input").fill("");

    await page.route("**/api/message/**", (route) => route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ message: "x", retryAfter: 7500 }) }));
    await send(page, "hello again");
    await page.waitForSelector("[role=alert]");
    check("usage limit message is friendly", /resets in about 2h 5m/.test(await page.locator("[role=alert]").first().innerText()));
    await page.unroute("**/api/message/**");
    await page.getByLabel("Dismiss message").click();
    await page.getByLabel("Message input").fill("");

    // =============== slow reply hint + chat menu export ===============
    await send(page, "veryslow please");
    await page.waitForSelector("text=Still thinking", { timeout: 20000 });
    check("'Still thinking' hint appears", true);
    await waitReply(page, 1);
    await waitTypingDone(page);
    await page.getByLabel("Chat options").click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Export as Markdown" }).click()]);
    check("export downloads a .md file", /\.md$/.test(download.suggestedFilename()), download.suggestedFilename());
    check("export shows a toast", await page.getByText("Chat exported").count() === 1);
    const mono7 = await findColorful(page);
    check("toast + chat are strictly grey/black", mono7.length === 0, mono7.join(" | "));

    // =============== logout returns to the guest chat ===============
    await page.getByRole("button", { name: /Priya/ }).click();
    await page.getByRole("menuitem", { name: "Log out" }).click();
    await page.waitForSelector(".auth-pill");
    await page.waitForFunction(() => { const a = document.querySelector("aside"); return a.parentElement.getBoundingClientRect().width < 2 || getComputedStyle(a).visibility === "hidden"; }, null, { timeout: 1500 }).catch(() => {});
    check("after logout: sidebar hides again", await page.locator("aside").evaluate((el) => el.parentElement.getBoundingClientRect().width < 2 || getComputedStyle(el).visibility === "hidden"));
    check("logout shows the chat again (no landing page)", await page.locator(".landing").count() === 0 && await page.getByLabel("Message input").count() === 1);
    await page.locator(".auth-pill-login").click();
    await page.fill("#login-email", email);
    await page.fill("#login-password", "Str0ng!Passw0rd");
    await page.getByRole("dialog").locator("form button[type=submit]").click();
    await page.waitForSelector("text=Priya");
    check("login from the header works (sidebar back with chats)", await page.locator("aside button[aria-label^=Delete]").count() >= 1);
    // =============== phone ===============
    const mobileEmail = `mob${Date.now()}@test.com`;
    const su = await fetch((process.env.API_DIRECT || "http://localhost:5173") + "/api/user/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Mobile User", email: mobileEmail, password: "Str0ng!Passw0rd" }) });
    check("api signup without age", su.status === 201);
    const m = await newPage({ mobile: true });
    check("mobile: the chat opens directly", await m.getByLabel("Message input").count() === 1 && await m.locator(".landing").count() === 0);
    check("mobile: no sideways scroll", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await m.screenshot({ path: "shots/v3-mobile-home.png" });
    check("mobile guests: no menu button", !(await m.getByLabel("Open sidebar").isVisible()));
    check("mobile guests: no New chat button", await m.getByLabel("New chat").count() === 0);
    check("mobile: Log in / Sign up fit in the header", await m.evaluate(() => { const r = document.querySelector(".auth-pill").getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth; }));
    await m.locator(".auth-pill-login").click();
    await m.waitForTimeout(900);
    await m.fill("#login-email", mobileEmail);
    await m.fill("#login-password", "Str0ng!Passw0rd");
    await m.getByRole("dialog").locator("form button[type=submit]").click();
    await m.waitForSelector("text=Mobile", { state: "attached" });
    await m.waitForTimeout(800);
    check("mobile: 3 suggestion cards (4th hidden)", await m.locator(".suggestion-card:visible").count() === 3, String(await m.locator(".suggestion-card:visible").count()));
    const box = m.getByLabel("Message input");
    await box.fill("line one");
    await box.press("Enter");
    check("mobile: Enter adds a new line", (await box.inputValue()).includes("\n") && await m.locator(".user-message").count() === 0);
    await box.type("line two");
    await m.getByLabel("Send message").click();
    await m.waitForSelector(".assistant-message-content", { timeout: 20000 });
    check("mobile: send button sends multi-line text", /line one\s+line two/.test(await m.locator(".user-message").first().innerText()));
    check("mobile: header has New chat button", await m.getByLabel("New chat").count() === 1);
    check("mobile: menu button appears after login", await m.getByLabel("Open sidebar").isVisible());
    await m.screenshot({ path: "shots/v2-mobile-chat.png" });
} catch (e) {
    console.error("SCRIPT ERROR", e.message.split("\n").slice(0, 14).join(" | "));
    failures++;
} finally {
    if (errors.length) console.log("Browser errors:", errors);
    console.log(failures === 0 ? "\nALL UI CHECKS PASSED" : `\n${failures} UI CHECK(S) FAILED`);
    await browser.close();
    process.exit(failures === 0 ? 0 : 1);
}
