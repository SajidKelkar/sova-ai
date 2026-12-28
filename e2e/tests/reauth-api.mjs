import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
process.env.JWT_SECRET = "local-dev-secret";
const { createToken } = await import(pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../backend/src/utils/authToken.js")).href);
const API = "http://localhost:3000";
for (let i = 0; i < 60; i++) { try { await fetch(API + "/health"); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
const call = async (path, cookie, { method = "GET", body } = {}) => {
  const res = await fetch(API + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), cookie, origin: "http://localhost:5173" }, body: body ? JSON.stringify(body) : undefined });
  const set = (res.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).find((v) => v.startsWith("token="));
  let json = null; try { json = await res.json(); } catch {} return { status: res.status, json, cookie: set };
};
const id = Date.now(); const email = `reauth${id}@gmail.com`;
const cred = (sub, e = email) => `test-google|${sub}|${e}|true|Reauth Person`;
const first = await call("/api/user/google", "", { method: "POST", body: { credential: cred(`sub-ra-${id}`) } });
check("Google account created", first.status === 200 && first.cookie);
const profile = (await call("/api/user/profile", first.cookie)).json;
// a session that started an hour ago (like a cookie taken from someone's browser)
const userId = JSON.parse(Buffer.from(first.cookie.split("=")[1].split(".")[1], "base64url").toString()).id;
const oldCookie = "token=" + createToken(profile.email, userId, Math.floor(Date.now() / 1000) - 3600);
check("old session still works for normal use", (await call("/api/user/profile", oldCookie)).status === 200);
let r = await call("/api/user/set-password", oldCookie, { method: "POST", body: { newPassword: "Thi3f!Passw0rd" } });
check("old session cannot set a password", r.status === 403 && r.json.code === "REAUTH_REQUIRED", JSON.stringify(r));
check("so no password was added", (await call("/api/user/profile", oldCookie)).json.hasPassword === false);
r = await call("/api/user/google/reauth", oldCookie, { method: "POST", body: { credential: cred(`someone-else-${id}`) } });
check("confirming with a different Google account is refused", r.status === 403, JSON.stringify(r));
r = await call("/api/user/google/reauth", oldCookie, { method: "POST", body: { credential: cred(`sub-ra-${id}`) } });
check("confirming with the connected Google account works", r.status === 200 && r.cookie, JSON.stringify(r));
check("the old session token is retired", (await call("/api/user/profile", oldCookie)).status === 401);
r = await call("/api/user/set-password", r.cookie, { method: "POST", body: { newPassword: "Own3r!Passw0rd" } });
check("after confirming, the password can be set", r.status === 200, JSON.stringify(r));
check("reauth needs a session", (await call("/api/user/google/reauth", "", { method: "POST", body: { credential: cred(`sub-ra-${id}`) } })).status === 401);
console.log(results.every(Boolean) ? "ALL REAUTH CHECKS PASSED" : "SOME REAUTH CHECKS FAILED");
