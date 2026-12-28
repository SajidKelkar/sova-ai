const API = "http://localhost:3000";
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
// tiny cookie jar per "device"
function device() {
  let cookie = "";
  return async (path, { method = "GET", body } = {}) => {
    const res = await fetch(API + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), origin: "http://localhost:5173" }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.getSetCookie?.() || [];
    for (const c of set) { const v = c.split(";")[0]; if (v.startsWith("token=")) cookie = v === "token=" ? "" : v; }
    let json = null; try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
}
for (let i = 0; i < 40; i++) { try { await fetch(API + "/health"); break; } catch { await new Promise(r => setTimeout(r, 500)); } }
const email = `acct${Date.now()}@test.com`, pass1 = "Str0ng!Passw0rd", pass2 = "N3w!Passw0rd9";
const laptop = device(), phone = device();
check("signup", (await laptop("/api/user/signup", { method: "POST", body: { name: "Sajid Kelkar", age: 24, email, password: pass1 } })).status === 201);
await new Promise((res) => setTimeout(res, 1100)); // separate devices sign in at different moments
check("second device logs in", (await phone("/api/user/login", { method: "POST", body: { email, password: pass1 } })).status === 200);
let p = await laptop("/api/user/profile");
check("profile has createdAt", !!p.json?.createdAt && !Number.isNaN(Date.parse(p.json.createdAt)), JSON.stringify(p.json));
check("profile has lifetime tokens", typeof p.json?.usage?.totalTokenUsed === "number", JSON.stringify(p.json?.usage));
check("profile never exposes the password", !JSON.stringify(p.json).includes("password"));
const sent = await laptop("/api/message", { method: "POST", body: { content: "hello stats", model: "openrouter/free" } }); console.log("send:", sent.status, JSON.stringify(sent.json).slice(0, 160));
let s = await laptop("/api/user/stats");
check("stats count chats and sent messages", s.status === 200 && s.json.chatCount === 1 && s.json.messageCount === 1, JSON.stringify(s));
// ---- edit profile ----
let r = await laptop("/api/user/profile", { method: "PATCH", body: { name: "  Sajid K  ", age: 25 } });
check("edit name + age", r.status === 200 && r.json.name === "Sajid K" && r.json.age === 25, JSON.stringify(r));
r = await laptop("/api/user/profile", { method: "PATCH", body: { age: null } });
check("remove age", r.status === 200 && r.json.age === undefined && r.json.name === "Sajid K", JSON.stringify(r));
check("age removal is saved", (await laptop("/api/user/profile")).json.age === undefined);
r = await laptop("/api/user/profile", { method: "PATCH", body: { email: "hacker@x.com" } });
check("email cannot be changed", r.status === 400 && (await laptop("/api/user/profile")).json.email === email, JSON.stringify(r));
r = await laptop("/api/user/profile", { method: "PATCH", body: { name: "ab" } });
check("short name rejected", r.status === 400, JSON.stringify(r));
r = await device()("/api/user/profile", { method: "PATCH", body: { name: "Nobody" } });
check("edit needs a session", r.status === 401);
// ---- change password ----
r = await laptop("/api/user/change-password", { method: "POST", body: { currentPassword: "Wrong!Pass1", newPassword: pass2 } });
check("wrong current password -> 400 (not a logout)", r.status === 400 && /incorrect/.test(r.json.message), JSON.stringify(r));
r = await laptop("/api/user/change-password", { method: "POST", body: { currentPassword: pass1, newPassword: "weak" } });
check("weak new password rejected", r.status === 400, JSON.stringify(r));
r = await laptop("/api/user/change-password", { method: "POST", body: { currentPassword: pass1, newPassword: pass1 } });
check("same password rejected", r.status === 400 && /different/.test(r.json.message), JSON.stringify(r));
await new Promise((res) => setTimeout(res, 1100)); // so the phone's session clearly started earlier
r = await laptop("/api/user/change-password", { method: "POST", body: { currentPassword: pass1, newPassword: pass2 } });
check("password changed", r.status === 200, JSON.stringify(r));
check("this device stays signed in", (await laptop("/api/user/profile")).status === 200);
r = await phone("/api/user/profile");
check("other device is signed out", r.status === 401 && /signed out/.test(r.json.message), JSON.stringify(r));
check("old password no longer works", (await device()("/api/user/login", { method: "POST", body: { email, password: pass1 } })).status === 401);
const fresh = device();
check("new password works", (await fresh("/api/user/login", { method: "POST", body: { email, password: pass2 } })).status === 200);
check("a new login after the change is not refused", (await fresh("/api/user/profile")).status === 200);
// ---- brute force protection ----
let codes = [];
for (let i = 0; i < 7; i++) codes.push((await fresh("/api/user/change-password", { method: "POST", body: { currentPassword: "Guess" + i + "!Aa1", newPassword: "An0ther!Pass" } })).status);
check("5 wrong guesses, then 429", codes.slice(0, 5).every((c) => c === 400) && codes.slice(5).every((c) => c === 429), codes.join(","));
check("the session survives wrong guesses", (await fresh("/api/user/profile")).status === 200);
console.log(results.every(Boolean) ? "ALL ACCOUNT API CHECKS PASSED" : "SOME ACCOUNT API CHECKS FAILED");
