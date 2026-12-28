const API = "http://localhost:3000";
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
let cookie = "";
const call = async (path, { method = "GET", body } = {}) => {
  const res = await fetch(API + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), origin: "http://localhost:5173" }, body: body ? JSON.stringify(body) : undefined });
  for (const c of res.headers.getSetCookie?.() || []) { const v = c.split(";")[0]; if (v.startsWith("token=")) cookie = v; }
  let json = null; try { json = await res.json(); } catch {} return { status: res.status, json };
};
const email = `pers${Date.now()}@test.com`;
await call("/api/user/signup", { method: "POST", body: { name: "Sajid Kelkar", email, password: "Str0ng!Passw0rd" } });
let p = (await call("/api/user/profile")).json;
check("new users get default preferences", p.preferences && p.preferences.replyStyle === "balanced" && p.preferences.nickname === null && p.preferences.about === null, JSON.stringify(p.preferences));
let r = await call("/api/user/profile", { method: "PATCH", body: { nickname: " Saj ", about: "  Student in Pune who loves cricket  ", replyStyle: "concise" } });
check("save personalization", r.status === 200 && r.json.preferences.nickname === "Saj" && r.json.preferences.about === "Student in Pune who loves cricket" && r.json.preferences.replyStyle === "concise", JSON.stringify(r));
check("name untouched by a preferences-only edit", r.json.name === "Sajid Kelkar");
check("bad reply style rejected", (await call("/api/user/profile", { method: "PATCH", body: { replyStyle: "rude" } })).status === 400);
check("too-long about rejected", (await call("/api/user/profile", { method: "PATCH", body: { about: "x".repeat(401) } })).status === 400);
const ask = async (text) => (await call("/api/message", { method: "POST", body: { content: text, model: "openrouter/free" } })).json?.reply || "";
let reply = await ask("show-system please");
check("AI receives the nickname, about and style", /Call the user: Saj/.test(reply) && /About the user \(in their words\): "Student in Pune who loves cricket"/.test(reply) && /short, to-the-point/.test(reply), reply.slice(0, 400));
r = await call("/api/user/profile", { method: "PATCH", body: { nickname: "", about: null, replyStyle: "balanced" } });
check("clearing personalization", r.status === 200 && r.json.preferences.nickname === null && r.json.preferences.about === null && r.json.preferences.replyStyle === "balanced", JSON.stringify(r.json?.preferences));
reply = await ask("show-system again");
check("AI gets the plain instructions after clearing", reply.startsWith("SYSTEM>>") && !/Personalization/.test(reply), reply.slice(0, 200));
console.log(results.every(Boolean) ? "ALL PERSONALIZATION API CHECKS PASSED" : "SOME PERSONALIZATION API CHECKS FAILED");
