const API = "http://localhost:3000";
for (let i = 0; i < 60; i++) { try { await fetch(API + "/health"); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", n, ok ? "" : "-> " + d); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function device() {
  let cookie = "";
  const call = async (path, { method = "GET", body, origin = "http://localhost:5173" } = {}) => {
    const res = await fetch(API + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}) }, body: body ? JSON.stringify(body) : undefined });
    for (const c of res.headers.getSetCookie?.() || []) { const v = c.split(";")[0]; if (v.startsWith("token=")) cookie = v === "token=" ? "" : v; }
    let json = null; try { json = await res.json(); } catch {}
    // The sign-in rate limit (10/min per IP) is expected to trip in a long test: wait it out once.
    if (res.status === 429 && !call.retrying) { const wait = Number(res.headers.get("retry-after") || 60); console.log(`   (rate limit reached, waiting ${wait}s)`); await sleep((wait + 1) * 1000); call.retrying = true; try { return await call(path, { method, body, origin }); } finally { call.retrying = false; } }
    return { status: res.status, json };
  };
  call.hasCookie = () => Boolean(cookie);
  return call;
}
const id = Date.now();
const cred = (sub, email, verified = true, name = "Google Person") => `test-google|${sub}|${email}|${verified}|${name}`;
// ---- new account via Google ----
const g = device(); const gEmail = `g${id}@gmail.com`;
let r = await g("/api/user/google", { method: "POST", body: { credential: cred(`sub-${id}`, gEmail.toUpperCase(), true, "  Priya   Sharma ") } });
check("Google sign-in creates an account and signs in", r.status === 200 && g.hasCookie(), JSON.stringify(r));
let p = (await g("/api/user/profile")).json;
check("profile: name from Google, email normalised, photo, no password", p.name === "Priya Sharma" && p.email === gEmail && p.avatarUrl?.startsWith("https://lh3.googleusercontent.com/") && p.hasPassword === false && p.googleConnected === true, JSON.stringify(p));
const again = device();
check("signing in again finds the same account", (await again("/api/user/google", { method: "POST", body: { credential: cred(`sub-${id}`, gEmail) } })).status === 200 && (await again("/api/user/profile")).json.email === gEmail);
check("password login on a Google-only account explains what to do", /Continue with Google/.test((await device()("/api/user/login", { method: "POST", body: { email: gEmail, password: "Anything1!" } })).json?.message ?? ""));
check("password signup with that email is refused", (await device()("/api/user/signup", { method: "POST", body: { name: "Copy Cat", email: gEmail, password: "Str0ng!Passw0rd" } })).status === 409);
check("change password needs a password first", /does not have a password/.test((await g("/api/user/change-password", { method: "POST", body: { currentPassword: "x", newPassword: "N3w!Passw0rd" } })).json?.message ?? ""));
check("disconnecting Google without a password is refused", (await g("/api/user/google/unlink", { method: "POST" })).status === 400);
// ---- refusals ----
check("unverified Google email is refused", (await device()("/api/user/google", { method: "POST", body: { credential: cred(`sub-u-${id}`, `u${id}@gmail.com`, false) } })).status === 401);
check("a forged token (not signed by Google) is refused", (await device()("/api/user/google", { method: "POST", body: { credential: "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl-forged-token-xx" } })).status === 401);
check("extra fields are refused", (await device()("/api/user/google", { method: "POST", body: { credential: cred(`sub-x-${id}`, `x${id}@gmail.com`), email: "evil@x.com" } })).status === 400);
check("Google sign-in from another website is refused", (await device()("/api/user/google", { method: "POST", origin: "https://evil.example", body: { credential: cred(`sub-e-${id}`, `e${id}@gmail.com`) } })).status === 403);
// ---- pre-hijack protection: password account first, then Google with the same email ----
const victimEmail = `v${id}@gmail.com`;
const attacker = device();
await attacker("/api/user/signup", { method: "POST", body: { name: "Not The Owner", email: victimEmail, password: "Att4cker!Pass" } });
const owner = device();
r = await owner("/api/user/google", { method: "POST", body: { credential: cred(`sub-v-${id}`, victimEmail) } });
check("Google never takes over an existing password account", r.status === 409 && r.json.code === "ACCOUNT_EXISTS" && !owner.hasCookie(), JSON.stringify(r));
check("that account is still not connected to Google", (await attacker("/api/user/profile")).json.googleConnected === false);
// ---- linking from Settings (signed in with the password) ----
const pw = device(); const pwEmail = `p${id}@gmail.com`;
await pw("/api/user/signup", { method: "POST", body: { name: "Password User", email: pwEmail, password: "Str0ng!Passw0rd" } });
check("link needs a session", (await device()("/api/user/google/link", { method: "POST", body: { credential: cred(`sub-p-${id}`, pwEmail) } })).status === 401);
check("link refuses a Google account with a different email", (await pw("/api/user/google/link", { method: "POST", body: { credential: cred(`sub-p2-${id}`, `other${id}@gmail.com`) } })).status === 400);
check("link refuses a Google account used by another Sova account", (await pw("/api/user/google/link", { method: "POST", body: { credential: cred(`sub-${id}`, pwEmail) } })).status === 409);
r = await pw("/api/user/google/link", { method: "POST", body: { credential: cred(`sub-p-${id}`, pwEmail) } });
check("link the matching Google account", r.status === 200 && r.json.googleConnected === true && r.json.hasPassword === true, JSON.stringify(r));
const viaGoogle = device();
check("now Google sign-in opens the same account", (await viaGoogle("/api/user/google", { method: "POST", body: { credential: cred(`sub-p-${id}`, pwEmail) } })).status === 200 && (await viaGoogle("/api/user/profile")).json.email === pwEmail);
check("the password still works too", (await device()("/api/user/login", { method: "POST", body: { email: pwEmail, password: "Str0ng!Passw0rd" } })).status === 200);
r = await pw("/api/user/google/unlink", { method: "POST" });
check("disconnect Google (password set)", r.status === 200 && r.json.googleConnected === false && r.json.avatarUrl === null, JSON.stringify(r));
check("after disconnecting, Google sign-in no longer opens it", (await device()("/api/user/google", { method: "POST", body: { credential: cred(`sub-p-${id}`, pwEmail) } })).json?.code === "ACCOUNT_EXISTS");
// ---- set a password on the Google-only account ----
check("set password: weak refused", (await g("/api/user/set-password", { method: "POST", body: { newPassword: "weak" } })).status === 400);
check("set password", (await g("/api/user/set-password", { method: "POST", body: { newPassword: "Fr3sh!Passw0rd" } })).status === 200);
check("profile now has a password", (await g("/api/user/profile")).json.hasPassword === true);
check("set password cannot overwrite an existing one", /already have a password/.test((await g("/api/user/set-password", { method: "POST", body: { newPassword: "An0ther!Passw0rd" } })).json?.message ?? ""));
check("email + new password now works", (await device()("/api/user/login", { method: "POST", body: { email: gEmail, password: "Fr3sh!Passw0rd" } })).status === 200);
// ---- two first sign-ins at the same moment ----
const sub = `sub-race-${id}`, raceEmail = `race${id}@gmail.com`;
const [a, b] = await Promise.all([device()("/api/user/google", { method: "POST", body: { credential: cred(sub, raceEmail) } }), device()("/api/user/google", { method: "POST", body: { credential: cred(sub, raceEmail) } })]);
check("two simultaneous first sign-ins both succeed, one account", a.status === 200 && b.status === 200, `${a.status},${b.status}`);
// ---- delete a Google-only account ----
const del = device(); await del("/api/user/google", { method: "POST", body: { credential: cred(`sub-d-${id}`, `d${id}@gmail.com`) } });
check("a Google-only account can be deleted", (await del("/api/user/delete", { method: "POST" })).status === 200 && (await device()("/api/user/google", { method: "POST", body: { credential: cred(`sub-d-${id}`, `d${id}@gmail.com`) } })).status === 200);
console.log(results.every(Boolean) ? "ALL GOOGLE API CHECKS PASSED" : "SOME GOOGLE API CHECKS FAILED");
