// Streamed replies (Server-Sent Events) at the API level: event order, saving, Stop, failures,
// locks, and the JSON answer that older pages still get.
const API = "http://localhost:3000";
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let cookie = "";
const headers = (extra = {}) => ({ "content-type": "application/json", origin: "http://localhost:5173", ...(cookie ? { cookie } : {}), ...extra });
const call = async (path, { method = "GET", body } = {}) => {
  const res = await fetch(API + path, { method, headers: headers(), body: body ? JSON.stringify(body) : undefined });
  for (const c of res.headers.getSetCookie?.() || []) { const v = c.split(";")[0]; if (v.startsWith("token=")) cookie = v; }
  let json = null; try { json = await res.json(); } catch {} return { status: res.status, json };
};
// Reads a whole stream. stopAfterDeltas: abort the request after that many pieces (the Stop button).
const stream = async (path, body, { stopAfterDeltas = 0 } = {}) => {
  const controller = new AbortController();
  const started = Date.now();
  const res = await fetch(API + path, { method: "POST", headers: headers({ accept: "text/event-stream" }), body: JSON.stringify(body), signal: controller.signal });
  const out = { status: res.status, type: res.headers.get("content-type") || "", events: [], text: "", firstDeltaMs: null, json: null };
  if (!out.type.includes("text/event-stream")) { try { out.json = await res.json(); } catch {} return out; }
  const reader = res.body.getReader(); const decoder = new TextDecoder(); let buf = ""; let deltas = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) !== -1) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block)?.[1]; const data = /^data: (.*)$/m.exec(block)?.[1];
        if (!ev) continue;
        const parsed = JSON.parse(data); out.events.push({ ev, data: parsed });
        if (ev === "delta") { out.text += parsed.t; deltas += 1; if (out.firstDeltaMs === null) out.firstDeltaMs = Date.now() - started; }
        if (stopAfterDeltas && deltas >= stopAfterDeltas) { controller.abort(); return out; }
      }
    }
  } catch (e) { if (e.name !== "AbortError") throw e; }
  return out;
};
const names = (o) => o.events.map((e) => e.ev).filter((e, i, a) => e !== "delta" || a[i - 1] !== "delta").join(",");

await call("/api/user/signup", { method: "POST", body: { name: "Stream Tester", email: `stream${Date.now()}@test.com`, password: "Str0ng!Passw0rd" } });

// 1) New chat, streamed
let s = await stream("/api/message/", { content: "Hello stream", model: "openrouter/free" });
const done = s.events.find((e) => e.ev === "done")?.data;
check("a streamed reply answers with text/event-stream", s.status === 200 && s.type.includes("text/event-stream"), `${s.status} ${s.type}`);
check("events arrive in order: meta, delta..., done", names(s) === "meta,delta,done", names(s));
check("several pieces of text are streamed", s.events.filter((e) => e.ev === "delta").length > 5);
check("the first words come long before the reply is complete", s.firstDeltaMs !== null && s.firstDeltaMs < 2500, `${s.firstDeltaMs}ms`);
check("meta carries the new chat's id", s.events[0].data.isNewChat === true && s.events[0].data.chatId === String(done?.chatId), JSON.stringify(s.events[0].data));
check("done carries both saved messages and the title", done?.userMessage?.content === "Hello stream" && done?.assistantMessage?.content === s.text && done?.topic === "Hello stream" && done?.stopped === false, JSON.stringify(done)?.slice(0, 300));
check("done reports token usage", done?.usage?.totalTokens === 100 && typeof done?.tokenUsed === "number" && done?.tokenLimit > 0);
const chatId = String(done.chatId);
let saved = (await call(`/api/message/${chatId}`)).json?.msg || [];
check("the streamed exchange is saved exactly once", saved.length === 2 && saved[1].content === s.text, String(saved.length));

// 2) Existing chat keeps its history
s = await stream(`/api/message/${chatId}`, { content: "Second question" });
check("a follow-up in the same chat streams too", names(s) === "meta,delta,done" && s.events[0].data.isNewChat === false, names(s));
check("the model sees the earlier messages", /Messages in context: 3/.test(s.text), s.text.slice(0, 200));

// 3) Stop: the part written so far is saved
s = await stream(`/api/message/${chatId}`, { content: "longreply please" }, { stopAfterDeltas: 4 });
const partial = s.text;
await sleep(800);
saved = (await call(`/api/message/${chatId}`)).json?.msg || [];
const last = saved.at(-1);
check("Stop saves the user's message and the partial reply", saved.length === 6 && saved.at(-2).content === "longreply please" && last.role === "assistant", `count ${saved.length}`);
check("the saved partial reply is at least what the user saw", last && last.content.startsWith(partial) && last.content.length < 1500, `${partial.length} vs ${last?.content.length}`);
const usageAfterStop = (await call("/api/user/profile")).json?.usage?.tokenUsed;
check("a stopped reply still counts tokens", typeof usageAfterStop === "number" && usageAfterStop > 200, String(usageAfterStop));

// 4) The chat is unlocked right after the stopped reply was saved
s = await stream(`/api/message/${chatId}`, { content: "after stop" });
check("the next message after Stop works", names(s) === "meta,delta,done", names(s));

// 5) Stop before the first word saves nothing
const beforeCount = ((await call(`/api/message/${chatId}`)).json?.msg || []).length;
{
  const controller = new AbortController();
  const res = await fetch(`${API}/api/message/${chatId}`, { method: "POST", headers: headers({ accept: "text/event-stream" }), body: JSON.stringify({ content: "slow then stopped" }), signal: controller.signal });
  await res.body.getReader().read(); // the meta event
  controller.abort();
}
await sleep(9000);
check("Stop before any text saves nothing", ((await call(`/api/message/${chatId}`)).json?.msg || []).length === beforeCount);

// 6) Failures
s = await stream(`/api/message/${chatId}`, { content: "please fail" });
const err = s.events.find((e) => e.ev === "error")?.data;
check("an AI outage before any text arrives as an error event", names(s) === "meta,error" && err?.status === 503 && /busy/i.test(err?.message), names(s) + " " + JSON.stringify(err));
s = await stream(`/api/message/${chatId}`, { content: "stream-fail midway" });
check("a failure halfway sends some text, then an error event", /^meta,delta,error$/.test(names(s)), names(s));
await sleep(300);
const afterFailCount = ((await call(`/api/message/${chatId}`)).json?.msg || []).length;
check("failed replies are never saved", afterFailCount === beforeCount, `${afterFailCount} vs ${beforeCount}`);

// 7) Lock: a second message while the first is still being written
{
  const first = stream(`/api/message/${chatId}`, { content: "longreply number one" });
  await sleep(1500);
  const second = await stream(`/api/message/${chatId}`, { content: "second while busy" });
  check("a second message while replying is refused with 409", second.status === 409 && /still replying/i.test(second.json?.message), `${second.status}`);
  const firstDone = await first;
  check("the first reply still finishes", names(firstDone) === "meta,delta,done", names(firstDone));
}

// 8) Errors before streaming are normal JSON errors
s = await stream("/api/message/", { content: "   ", model: "openrouter/free" });
check("empty content is a JSON 400 (no stream)", s.status === 400 && s.json?.message === "content required", `${s.status}`);
s = await stream("/api/message/0123456789abcdef01234567", { content: "hi" });
check("unknown chat is a JSON 404", s.status === 404, `${s.status}`);
{
  const res = await fetch(`${API}/api/message/`, { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream", origin: "http://localhost:5173" }, body: JSON.stringify({ content: "hi", model: "openrouter/free" }) });
  check("not signed in is a JSON 401", res.status === 401);
}

// 8b) A new chat exists (and is listed) while its first reply is still being written.
// A second account, because the first one has used up its 12 messages per minute by now.
cookie = "";
await call("/api/user/signup", { method: "POST", body: { name: "Stream Tester Two", email: `stream2${Date.now()}@test.com`, password: "Str0ng!Passw0rd" } });
{
  const pending = stream("/api/message/", { content: "longreply listed while writing", model: "openrouter/free" });
  await sleep(1500);
  const recent = (await call("/api/chat/getRecentChats")).json?.chats || [];
  check("a new chat is listed while its first reply is written", recent.some((c) => c.topic === "longreply listed while writing"), recent.map((c) => c.topic).join(" | "));
  const finished = await pending;
  check("...and its reply then finishes normally", names(finished) === "meta,delta,done" && finished.events[0].data.topic === "longreply listed while writing", names(finished));
}
{
  const failed = await stream("/api/message/", { content: "new chat that will fail", model: "openrouter/free" });
  await sleep(300);
  const recent = (await call("/api/chat/getRecentChats")).json?.chats || [];
  check("a new chat whose first reply fails is removed again", names(failed) === "meta,error" && !recent.some((c) => c.topic === "new chat that will fail"), names(failed));
}
{
  const controller = new AbortController();
  const res = await fetch(`${API}/api/message/`, { method: "POST", headers: headers({ accept: "text/event-stream" }), body: JSON.stringify({ content: "slow new chat stopped early", model: "openrouter/free" }), signal: controller.signal });
  await res.body.getReader().read(); // the meta event
  controller.abort();
  // The server removes it right after it notices the closed connection; allow a slow machine time.
  let removed = false;
  for (let i = 0; i < 40 && !removed; i += 1) {
    const recent = (await call("/api/chat/getRecentChats")).json?.chats || [];
    removed = !recent.some((c) => c.topic === "slow new chat stopped early");
    if (!removed) await sleep(250);
  }
  check("a new chat stopped before any text is removed again", removed);
}

// 8c) Today's date and web search
{
  const sys = await stream("/api/message/", { content: "show-system", model: "openrouter/free", timeZone: "Asia/Kolkata" });
  const year = new Date().getUTCFullYear();
  check("the model is told today's date in the user's time zone", new RegExp(`Today is .*${year}.*\\(Asia/Kolkata\\)`).test(sys.text), sys.text.slice(0, 120));

  const plain = await stream("/api/message/", { content: "explain recursion simply", model: "openrouter/free" });
  check("an ordinary question does not search", !plain.events.some((e) => e.ev === "status" || e.ev === "sources") && !/Web results used/.test(plain.text), names(plain));

  const news = await stream("/api/message/", { content: "what's the latest news today", model: "openrouter/free" });
  const srcEvent = news.events.find((e) => e.ev === "sources")?.data;
  check("a news question searches: status, sources, then the reply", /^meta,status,sources,delta,done$/.test(names(news)), names(news));
  check("only https sources are passed on", srcEvent?.sources?.length === 2 && srcEvent.sources.every((s) => s.url.startsWith("https://") && !("snippet" in s)), JSON.stringify(srcEvent));
  check("the model got the results", /Web results used: 2/.test(news.text), news.text.slice(0, 200));
  const newsDone = news.events.find((e) => e.ev === "done")?.data;
  check("the sources are saved with the reply", newsDone?.assistantMessage?.sources?.length === 2);
  const reloaded = (await call(`/api/message/${newsDone.chatId}`)).json?.msg || [];
  check("...and come back when the chat is opened again", reloaded[1]?.sources?.[0]?.url === "https://news.example.com/today");

  const forced = await stream("/api/message/", { content: "hello", model: "openrouter/free", webSearch: true });
  check("'Search the web' searches even for a greeting", forced.events.some((e) => e.ev === "sources"), names(forced));

  const failed = await stream("/api/message/", { content: "latest searchdown news", model: "openrouter/free" });
  check("a failed search still answers (without sources)", /^meta,status,delta,done$/.test(names(failed)) && !/Web results used/.test(failed.text), names(failed));

  const t0 = Date.now();
  const slowSearch = await stream("/api/message/", { content: "latest searchstall news", model: "openrouter/free" });
  check("a slow search is given up after about 4 s, and the reply still comes", names(slowSearch) === "meta,status,delta,done" && Date.now() - t0 < 9000, `${Date.now() - t0}ms`);

  // Stop while searching saves nothing (and removes the new chat).
  const controller = new AbortController();
  const res = await fetch(`${API}/api/message/`, { method: "POST", headers: headers({ accept: "text/event-stream" }), body: JSON.stringify({ content: "latest searchstall stopped", model: "openrouter/free" }), signal: controller.signal });
  const reader = res.body.getReader();
  await reader.read();
  await sleep(500);
  controller.abort();
  let gone = false;
  for (let i = 0; i < 40 && !gone; i += 1) {
    gone = !((await call("/api/chat/getRecentChats")).json?.chats || []).some((c) => c.topic === "latest searchstall stopped");
    if (!gone) await sleep(250);
  }
  check("Stop while searching keeps nothing", gone);
}

// 8d) Weather questions use live weather data, not a web search
cookie = "";
await call("/api/user/signup", { method: "POST", body: { name: "Weather Tester", email: `weather${Date.now()}@test.com`, password: "Str0ng!Passw0rd" } });
{
  const w = await stream("/api/message/", { content: "weather in Pune today", model: "openrouter/free" });
  const status = w.events.find((e) => e.ev === "status")?.data;
  const src = w.events.find((e) => e.ev === "sources")?.data?.sources || [];
  check("a weather question checks the live weather (not a web search)", status?.stage === "weather" && /Weather data used: Pune, Test State, Testland/.test(w.text), JSON.stringify(status) + " " + w.text.slice(0, 160));
  check("...and links to the live forecast for that place", src.length === 1 && src[0].url === "https://www.google.com/search?q=weather%20Pune%2C%20Test%20State%2C%20Testland", JSON.stringify(src));

  const mine = await stream("/api/message/", { content: "give me link to see live weather in my city", model: "openrouter/free" });
  const mineSrc = mine.events.find((e) => e.ev === "sources")?.data?.sources || [];
  check("no city given: a link for the weather where the user is, and a question back", /Which city do you mean/.test(mine.text) && mineSrc[0]?.url === "https://www.google.com/search?q=weather%20near%20me", mine.text.slice(0, 120));
}

// A fresh account again: the searches above used this one's messages per minute.
cookie = "";
await call("/api/user/signup", { method: "POST", body: { name: "Stream Tester Three", email: `stream3${Date.now()}@test.com`, password: "Str0ng!Passw0rd" } });

// 9) Pages that do not ask for a stream still get the full JSON reply
const json = await call("/api/message/", { method: "POST", body: { content: "Plain JSON please", model: "openrouter/free" } });
check("JSON replies still work (status 201)", json.status === 201 && typeof json.json?.reply === "string" && json.json?.assistantMessage?.content === json.json?.reply && json.json?.topic === "Plain JSON please", `${json.status}`);
// 10) Regenerate and edit replace the latest exchange
{
  const first = await stream("/api/message/", { content: "First question", model: "openrouter/free" });
  const rid = String(first.events.find((e) => e.ev === "done").data.chatId);
  const second = (await stream(`/api/message/${rid}`, { content: "Second question" })).events.find((e) => e.ev === "done").data;
  const before = (await call(`/api/message/${rid}`)).json.msg;
  const regen = await stream(`/api/message/${rid}`, { content: "Second question", replace: String(second.userMessage._id) });
  const regenDone = regen.events.find((e) => e.ev === "done")?.data;
  let after = (await call(`/api/message/${rid}`)).json.msg;
  check("regenerate replaces the latest reply (same number of messages)", regenDone && after.length === 4 && after[2].content === "Second question" && after[3]._id === String(regenDone.assistantMessage._id), `${after.length}`);
  check("...the old exchange is gone", !after.some((m) => m._id === before[3]._id || m._id === before[2]._id));
  check("...and the model did not see the replaced reply", /Messages in context: 3/.test(regen.text), regen.text.slice(0, 160));
  const edit = await stream(`/api/message/${rid}`, { content: "Edited question", replace: String(regenDone.userMessage._id) });
  after = (await call(`/api/message/${rid}`)).json.msg;
  check("edit replaces the latest question with the new text", edit.events.some((e) => e.ev === "done") && after.length === 4 && after[2].content === "Edited question" && after[0].content === "First question", after.map((m) => m.content.slice(0, 20)).join(" | "));
  const older = await stream(`/api/message/${rid}`, { content: "x", replace: after[0]._id });
  check("an older message cannot be replaced (422, nothing changed)", older.status === 422 && (await call(`/api/message/${rid}`)).json.msg.length === 4, String(older.status));
  const bad = await stream(`/api/message/${rid}`, { content: "x", replace: "not-an-id" });
  check("an invalid id is refused", bad.status === 422, String(bad.status));
  const newChat = await stream("/api/message/", { content: "x", model: "openrouter/free", replace: after[2]._id });
  check("replace is refused for a new chat", newChat.status === 400, String(newChat.status));
  const failed = await stream(`/api/message/${rid}`, { content: "please fail now", replace: after[2]._id });
  after = (await call(`/api/message/${rid}`)).json.msg;
  check("a failed regenerate keeps the old exchange", failed.events.some((e) => e.ev === "error") && after.length === 4 && after[2].content === "Edited question", names(failed));
  const chatInfo = (await call("/api/chat/")).json;
  const listed = (chatInfo?.chats || chatInfo?.chat || chatInfo?.data || []).find?.((c) => String(c._id) === rid);
  if (listed && "messageCount" in listed) check("the chat's message count stays right", listed.messageCount === 4, String(listed.messageCount));
}
// 11) Attached images and documents
cookie = "";
await call("/api/user/signup", { method: "POST", body: { name: "Files Tester", email: `files${Date.now()}@test.com`, password: "Str0ng!Passw0rd" } });
{
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const doc = await stream("/api/message/", { content: "Summarise my notes", model: "openrouter/free", attachments: [{ kind: "document", name: "notes.txt", text: "The secret code is 4417." }] });
  const docDone = doc.events.find((e) => e.ev === "done")?.data;
  check("a document's text reaches the model", /Files read: notes\.txt/.test(doc.text), doc.text.slice(0, 200));
  check("...the saved message lists the file but not its text", docDone?.userMessage?.attachments?.[0]?.name === "notes.txt" && docDone.userMessage.attachments[0].text === undefined, JSON.stringify(docDone?.userMessage?.attachments));
  const fid = String(docDone.chatId);
  const listedMsgs = (await call(`/api/message/${fid}`)).json.msg;
  // (The mock reply quotes the prompt, so only the user's message is checked.)
  check("...and the chat's messages never return the document text", listedMsgs[0].attachments?.[0]?.kind === "document" && !JSON.stringify(listedMsgs[0]).includes("4417"), JSON.stringify(listedMsgs[0]));
  const follow = await stream(`/api/message/${fid}`, { content: "What was the code?" });
  check("a follow-up still has the document", /Earlier files: notes\.txt/.test(follow.text), follow.text.slice(0, 200));
  const img = await stream(`/api/message/${fid}`, { content: "What is in this picture?", attachments: [{ kind: "image", name: "pic.png", dataUrl: PNG }] });
  check("an image reaches a model that cannot see it only as a note", /Image arrived as a note only/.test(img.text) && !/base64/.test(img.text), img.text.slice(0, 200));
  const imgMsgs = (await call(`/api/message/${fid}`)).json.msg;
  check("...the image itself is not stored, only its name", imgMsgs.at(-2).attachments?.[0]?.name === "pic.png" && !JSON.stringify(imgMsgs).includes("base64"), JSON.stringify(imgMsgs.at(-2).attachments));
  const onlyFile = await stream("/api/message/", { content: "", model: "openrouter/free", attachments: [{ kind: "document", name: "report.md", text: "# Report" }] });
  const onlyDone = onlyFile.events.find((e) => e.ev === "done")?.data;
  check("a message can be just a file (titled after it)", onlyDone?.topic === "report.md" && /Files read: report\.md/.test(onlyFile.text), JSON.stringify(onlyDone?.topic));
  const bad = [
    [{ kind: "image", name: "x.svg", dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" }],
    [{ kind: "image", name: "x.png", dataUrl: "https://evil.example/x.png" }],
    [{ kind: "document", name: "e.txt", text: "   " }],
    [{ kind: "video", name: "v.mp4" }],
    Array(5).fill({ kind: "document", name: "d.txt", text: "x" }),
    "not a list",
  ];
  const statuses = [];
  for (const attachments of bad) statuses.push((await call(`/api/message/${fid}`, { method: "POST", body: { content: "x", attachments } })).status);
  check("bad attachments are refused (400) and nothing is saved", statuses.every((s) => s === 400) && (await call(`/api/message/${fid}`)).json.msg.length === imgMsgs.length, statuses.join(","));
}
// 12) Large bodies are only read for signed-in users sending a message
{
  const big = JSON.stringify({ content: "x", attachments: [{ kind: "document", name: "big.txt", text: "y".repeat(300_000) }] });
  const anon = await fetch(API + "/api/message/", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:5173" }, body: big });
  check("a large message from someone not signed in is refused before it is read (401)", anon.status === 401, String(anon.status));
  const otherRoute = await fetch(API + "/api/user/login", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:5173" }, body: big });
  check("other routes keep the small body limit (413)", otherRoute.status === 413, String(otherRoute.status));
  const tooMuchText = await call("/api/message/", { method: "POST", body: { content: "x", model: "openrouter/free", attachments: [{ kind: "document", name: "big.txt", text: "y".repeat(300_000) }] } });
  check("documents over the text limit are refused with a reason", tooMuchText.status === 400 && /at most/.test(tooMuchText.json?.message || ""), `${tooMuchText.status} ${tooMuchText.json?.message}`);
}

console.log(results.every(Boolean) ? "ALL STREAM API CHECKS PASSED" : "SOME STREAM API CHECKS FAILED");
