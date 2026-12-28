const API = "http://localhost:3000";
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
function device() {
  let cookie = "";
  return async (path, { method = "GET", body } = {}) => {
    const res = await fetch(API + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), origin: "http://localhost:5173" }, body: body ? JSON.stringify(body) : undefined });
    for (const c of res.headers.getSetCookie?.() || []) { const v = c.split(";")[0]; if (v.startsWith("token=")) cookie = v === "token=" ? "" : v; }
    let json = null; try { json = await res.json(); } catch {} return { status: res.status, json };
  };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const email = `set${Date.now()}@test.com`, other = `oth${Date.now()}@test.com`, pass = "Str0ng!Passw0rd";
const laptop = device(), phone = device(), stranger = device();
await laptop("/api/user/signup", { method: "POST", body: { name: "Sajid Kelkar", email, password: pass } });
await stranger("/api/user/signup", { method: "POST", body: { name: "Other Person", email: other, password: pass } });
await sleep(1100);
await phone("/api/user/login", { method: "POST", body: { email, password: pass } });
// ---- delete all chats ----
const send = (dev, text) => dev("/api/message", { method: "POST", body: { content: text, model: "openrouter/free" } });
await send(laptop, "first chat"); await send(laptop, "second chat"); await send(stranger, "someone else's chat");
check("two chats before", (await laptop("/api/user/stats")).json.chatCount === 2);
check("delete all needs a session", (await device()("/api/chat", { method: "DELETE" })).status === 401);
let r = await laptop("/api/chat", { method: "DELETE" });
check("delete all chats", r.status === 200 && r.json.deletedChats === 2, JSON.stringify(r));
const stats = (await laptop("/api/user/stats")).json;
check("chats and messages are gone", stats.chatCount === 0 && stats.messageCount === 0, JSON.stringify(stats));
check("chat list is empty", ((await laptop("/api/chat/getRecentChats")).json?.chats ?? []).length === 0);
check("other users keep their chats", (await stranger("/api/user/stats")).json.chatCount === 1);
check("deleting again is fine (nothing left)", (await laptop("/api/chat", { method: "DELETE" })).json.deletedChats === 0);
// ---- sign out other devices ----
check("phone signed in before", (await phone("/api/user/profile")).status === 200);
await sleep(1100);
r = await laptop("/api/user/logout-others", { method: "POST" });
check("sign out others", r.status === 200, JSON.stringify(r));
check("this device stays signed in", (await laptop("/api/user/profile")).status === 200);
r = await phone("/api/user/profile");
check("other device is signed out", r.status === 401 && /signed out/.test(r.json.message), JSON.stringify(r));
const again = device();
check("signing in again works", (await again("/api/user/login", { method: "POST", body: { email, password: pass } })).status === 200 && (await again("/api/user/profile")).status === 200);
check("other accounts are not affected", (await stranger("/api/user/profile")).status === 200);
console.log(results.every(Boolean) ? "ALL SETTINGS API CHECKS PASSED" : "SOME SETTINGS API CHECKS FAILED");
