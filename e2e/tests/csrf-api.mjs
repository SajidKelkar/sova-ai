const API = "http://localhost:3000";
for (let i = 0; i < 40; i++) { try { await fetch(API + "/health"); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
let cookie = "";
const call = async (path, { method = "GET", body, origin = "http://localhost:5173", form = false } = {}) => {
  const headers = { ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}) };
  if (body && !form) headers["content-type"] = "application/json";
  if (form) headers["content-type"] = "application/x-www-form-urlencoded";
  const res = await fetch(API + path, { method, headers, body: body ? (form ? body : JSON.stringify(body)) : undefined });
  for (const c of res.headers.getSetCookie?.() || []) { const v = c.split(";")[0]; if (v.startsWith("token=")) cookie = v === "token=" ? "" : v; }
  let json = null; try { json = await res.json(); } catch {} return { status: res.status, json };
};
const email = `csrf${Date.now()}@test.com`;
check("signup from our frontend works", (await call("/api/user/signup", { method: "POST", body: { name: "Victim User", email, password: "Str0ng!Passw0rd" } })).status === 201);
const evil = "https://evil.example";
check("forged account delete (form POST from another site) is refused", (await call("/api/user/delete", { method: "POST", origin: evil, form: true, body: "x=1" })).status === 403);
check("account still exists", (await call("/api/user/profile")).status === 200);
check("forged logout is refused", (await call("/api/user/logout", { method: "POST", origin: evil, form: true, body: "x=1" })).status === 403);
check("forged sign-out-others is refused", (await call("/api/user/logout-others", { method: "POST", origin: evil })).status === 403);
check("forged message send is refused", (await call("/api/message", { method: "POST", origin: evil, body: { content: "hi", model: "openrouter/free" } })).status === 403);
check("forged signup/login from another site are refused", (await call("/api/user/login", { method: "POST", origin: evil, body: { email, password: "Str0ng!Passw0rd" } })).status === 403);
check("sandboxed page (Origin: null) is refused", (await call("/api/user/delete", { method: "POST", origin: "null", form: true, body: "x=1" })).status === 403);
check("still signed in after all forged attempts", (await call("/api/user/profile")).status === 200);
check("reading from another site is not blocked by the guard (CORS hides it)", (await call("/api/user/profile", { origin: evil })).status === 200);
check("our frontend can still act (send a message)", (await call("/api/message", { method: "POST", body: { content: "hello", model: "openrouter/free" } })).status === 201);
check("no-Origin clients (curl/server) still work", (await call("/api/user/logout-others", { method: "POST", origin: null })).status === 200);
console.log(results.every(Boolean) ? "ALL CSRF CHECKS PASSED" : "SOME CSRF CHECKS FAILED");
