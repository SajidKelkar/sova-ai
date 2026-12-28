// Test backend for the end-to-end suites. It runs the real backend code (backend/src) with:
//   - an in-memory MongoDB replica set (no real database needed),
//   - an in-memory Redis stand-in,
//   - a mocked AI (unless OPENROUTER_API_KEY is set),
//   - a stand-in for Google's token check that accepts "test-google|<sub>|<email>|<verified>|<name>".
// None of this is part of the production backend: it only exists here, for tests.
//
// Environment:
//   E2E_RELAX_IP_LIMIT=1   lift the per-IP sign-in limit (10/min), which every suite would hit because
//                          all tests come from one machine. Per-user limits stay active. Default: on.
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../backend");
const load = (p) => import(pathToFileURL(path.join(backend, p)).href);

const useRealAi = !!process.env.OPENROUTER_API_KEY?.trim();
process.env.OPENROUTER_API_KEY ||= "mock-key";
process.env.JWT_SECRET ||= "local-dev-secret";
process.env.REDIS_URL ||= "redis://unused";
process.env.NODE_ENV = "development";
process.env.FRONTEND_URL = "http://localhost:5173";
process.env.PORT = "3000";

const dbPath = path.join(os.tmpdir(), "sova-e2e", "mongo-data");
fs.mkdirSync(dbPath, { recursive: true });
const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [{ port: 27555, dbPath }],
});
process.env.MONGO_URL = replSet.getUri().split("/?")[0];

// ---- in-memory Redis stand-in ----
const { redisClient } = await load("src/config/redis.js");
const store = new Map();
const alive = (k) => { const e = store.get(k); if (!e) return null; if (e.exp && e.exp < Date.now()) { store.delete(k); return null; } return e; };
redisClient.get = async (k) => alive(k)?.v ?? null;
redisClient.set = async (k, v, o = {}) => {
    if ((o.condition === "NX" || o.NX) && alive(k)) return null;
    const sec = o.EX ?? o.expiration?.value;
    store.set(k, { v: String(v), exp: sec ? Date.now() + sec * 1000 : 0 });
    return "OK";
};
redisClient.del = async (k) => (store.delete(k) ? 1 : 0);
redisClient.incrBy = async (k, n) => { const e = alive(k); const v = Number(e?.v ?? 0) + n; store.set(k, { v: String(v), exp: e?.exp ?? 0 }); return v; };
const relaxIpLimit = process.env.E2E_RELAX_IP_LIMIT !== "0";
redisClient.incr = async (k) => (relaxIpLimit && k.startsWith("rate-limit:ip:") ? 1 : redisClient.incrBy(k, 1));
redisClient.ttl = async (k) => { const e = alive(k); if (!e) return -2; return e.exp ? Math.ceil((e.exp - Date.now()) / 1000) : -1; };
redisClient.expire = async (k, s) => { const e = alive(k); if (e) e.exp = Date.now() + s * 1000; return 1; };
redisClient.multi = () => {
    const ops = [];
    const chain = {
        incr(k) { ops.push(() => redisClient.incr(k)); return chain; },
        ttl(k) { ops.push(() => redisClient.ttl(k)); return chain; },
        async exec() { const out = []; for (const op of ops) out.push(await op()); return out; },
    };
    return chain;
};

// ---- mocked AI (only when no real key is given) ----
if (!useRealAi) {
    const { default: openRouter } = await load("src/config/openRouter.js");
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    openRouter.chat.send = async ({ chatRequest }) => {
        const last = chatRequest.messages.at(-1).content;
        const reply = (content) => ({
            model: "mock/sova-test-model",
            choices: [{ message: { content } }],
            usage: { promptTokens: 40, completionTokens: 60, totalTokens: 100 },
        });
        if (/^Summarize the above conversation/.test(last)) return reply("Mock summary of the earlier conversation.");
        if (/show-system/.test(last)) return reply("SYSTEM>>" + chatRequest.messages[0].content);
        await sleep(/veryslow/i.test(last) ? 28000 : /slow/i.test(last) ? 8000 : 1200);
        if (/fail/i.test(last)) throw Object.assign(new Error("mock outage"), { statusCode: 503 });
        const history = chatRequest.messages.filter((m) => m.role !== "system").length;
        return reply(
            `**Mock reply** (no real AI key set). You said:\n\n> ${last.slice(0, 200)}\n\n` +
            `Messages in context: ${history}\n\n` +
            "```js\nfunction greet(name) {\n  return `Hello, ${name}!`;\n}\n```\n\n" +
            "| Feature | Status |\n|---|---|\n| Markdown | ok |\n| Code | ok |\n\n" +
            "Tip: type a message containing `fail` to test the error path, or `slow` for an 8-second reply.",
        );
    };
}

// ---- Google sign-in stand-in (tests only): "test-google|<sub>|<email>|<verified>|<name>" ----
{
    const { googleVerifier, identityFromPayload, GOOGLE_CLIENT_ID } = await load("src/utils/googleAuth.js");
    const realVerify = googleVerifier.verify.bind(googleVerifier);
    googleVerifier.verify = async (credential) => {
        if (typeof credential === "string" && credential.startsWith("test-google|")) {
            const [, sub, email, verified, name] = credential.split("|");
            return identityFromPayload({ iss: "https://accounts.google.com", aud: GOOGLE_CLIENT_ID, sub, email, email_verified: verified === "true", name, picture: "https://lh3.googleusercontent.com/a/test-photo" });
        }
        return realVerify(credential);
    };
}const { default: connectDb } = await load("src/config/db.js");
const { default: app } = await load("src/app.js");
await connectDb();
app.listen(3000, () => console.log(`\nSOVA BACKEND READY on http://localhost:3000  (AI: ${useRealAi ? "REAL OpenRouter" : "MOCK"})`));
