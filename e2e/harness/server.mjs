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
// Web search: a stand-in (below) unless a real Tavily key is given. Budgets are high so test runs
// never hit them; the budget logic itself is covered by the backend unit tests.
const useRealSearch = !!process.env.TAVILY_API_KEY?.trim();
process.env.TAVILY_API_KEY ||= "mock";
process.env.SEARCH_DAILY_LIMIT ||= "100000";
process.env.SEARCH_USER_DAILY_LIMIT ||= "100000";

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
// Only the compare-and-delete script of chatLock.js is used.
redisClient.eval = async (_script, { keys, arguments: args }) => (alive(keys[0])?.v === args[0] ? redisClient.del(keys[0]) : 0);
redisClient.incrBy = async (k, n) => { const e = alive(k); const v = Number(e?.v ?? 0) + n; store.set(k, { v: String(v), exp: e?.exp ?? 0 }); return v; };
const relaxIpLimit = process.env.E2E_RELAX_IP_LIMIT !== "0";
redisClient.incr = async (k) => (relaxIpLimit && k.startsWith("rate-limit:ip:") ? 1 : redisClient.incrBy(k, 1));
redisClient.ttl = async (k) => { const e = alive(k); if (!e) return -2; return e.exp ? Math.ceil((e.exp - Date.now()) / 1000) : -1; };
redisClient.expire = async (k, s) => { const e = alive(k); if (e) e.exp = Date.now() + s * 1000; return 1; };
redisClient.multi = () => {
    const ops = [];
    const chain = {
        incr(k) { ops.push(() => redisClient.incr(k)); return chain; },
        get(k) { ops.push(() => redisClient.get(k)); return chain; },
        ttl(k) { ops.push(() => redisClient.ttl(k)); return chain; },
        async exec() { const out = []; for (const op of ops) out.push(await op()); return out; },
    };
    return chain;
};

// ---- mocked AI (only when no real key is given) ----
if (!useRealAi) {
    const { default: openRouter } = await load("src/config/openRouter.js");
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // Waits like a real model, but gives up at once when the request is aborted (Stop button).
    const wait = (ms, signal) => new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        const t = setTimeout(resolve, ms);
        signal?.addEventListener("abort", () => { clearTimeout(t); reject(Object.assign(new Error("aborted"), { name: "AbortError" })); }, { once: true });
    });
    const usage = { promptTokens: 40, completionTokens: 60, totalTokens: 100 };
    // Triggers in the user's message: fail, slow (8 s), veryslow (28 s), show-system,
    // stream-fail (fails after some text), longreply (a long, slowly streamed answer).
    const mockReply = (chatRequest) => {
        const last = chatRequest.messages.at(-1).content;
        if (/^Summarize the above conversation/.test(last)) return "Mock summary of the earlier conversation.";
        if (/show-system/.test(last)) return "SYSTEM>>" + chatRequest.messages[0].content;
        // A greeting gets a short answer, like a real model would give.
        if (/^(hi|hello|hey)\b[\s!.]*$/i.test(last.trim())) return "Hi! How can I help you today?";
        // An image in a reply (as a prompt-injected page might produce): must never be loaded automatically.
        if (/showimage/i.test(last)) return "Here is a picture: ![tracking pixel](https://evil.example/track.png?q=secret)";
        // A question-and-answer list written the way real models often do it: single line breaks
        // between the question and its answer. Each must still show on its own line.
        if (/qnareply/i.test(last)) {
            return "Here are some quick questions on the solar system.\n\n" +
                "## Questions and answers\n\n" +
                "**Q1. Which planet is closest to the Sun?**\nMercury. It orbits the Sun in just 88 days.\n\n" +
                "**Q2. Which planet is the largest?**\nJupiter. It is more than 11 times wider than Earth.\n\n" +
                "**Q3. Why is Mars red?**\nIron oxide (rust) in its dust and rocks.\n\n" +
                "---\n\n### Key points\n\n- **Inner planets:** rocky and small\n- **Outer planets:** gas and ice giants\n\n" +
                "1. Mercury\n2. Venus\n3. Earth";
        }
        const history = chatRequest.messages.filter((m) => m.role !== "system").length;
        const web = chatRequest.messages.find((m) => m.role === "system" && m.content.includes("<web_results>"));
        const webLine = web ? `Web results used: ${(web.content.match(/^\[\d+\] /gm) || []).length} [1]\n\n` : "";
        const weather = chatRequest.messages.find((m) => m.role === "system" && /Live weather data for|did not say which place/.test(m.content));
        const weatherLine = weather ? (/did not say which place/.test(weather.content) ? "Which city do you mean? [1]\n\n" : "Weather data used: " + /Live weather data for ([^(]+)/.exec(weather.content)[1].trim() + " [1]\n\n") : "";
        // Attached files: which documents it could read, and whether images arrived only as a note
        // (this stand-in is OpenRouter, which gets a note instead of the picture).
        const fileNames = (text) => [...String(text).matchAll(/<attached_file name="([^"]+)">/g)].map((m) => m[1]);
        const filesLine = fileNames(last).length ? `Files read: ${fileNames(last).join(", ")}\n\n` : "";
        const imageLine = /attached (an image|\d+ images) that you cannot see/.test(last) ? "Image arrived as a note only\n\n" : "";
        const earlier = chatRequest.messages.slice(0, -1).filter((m) => m.role === "user").flatMap((m) => fileNames(m.content));
        const earlierLine = earlier.length ? `Earlier files: ${earlier.join(", ")}\n\n` : "";
        const longPart = /longreply/i.test(last)
            ? Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}: this is a long streamed answer used to test scrolling and the Stop button.`).join("\n\n") + "\n\n"
            : "";
        return (
            `**Mock reply** (no real AI key set). You said:\n\n> ${last.slice(0, 200)}\n\n` +
            `Messages in context: ${history}\n\n` + webLine + weatherLine + filesLine + imageLine + earlierLine + longPart +
            "```js\nfunction greet(name) {\n  return `Hello, ${name}!`;\n}\n```\n\n" +
            "| Feature | Status |\n|---|---|\n| Markdown | ok |\n| Code | ok |\n\n" +
            "Tip: type a message containing `fail` to test the error path, or `slow` for an 8-second reply."
        );
    };
    openRouter.chat.send = async ({ chatRequest }, options = {}) => {
        const signal = options.signal;
        const last = chatRequest.messages.at(-1).content;
        const isSummary = /^Summarize the above conversation/.test(last);
        if (!isSummary && !/show-system/.test(last)) {
            await wait(/veryslow/i.test(last) ? 28000 : /slow/i.test(last) ? 8000 : 1200, signal);
            if (/fail/i.test(last) && !/stream-fail/i.test(last)) throw Object.assign(new Error("mock outage"), { statusCode: 503 });
        }
        const content = mockReply(chatRequest);
        if (!chatRequest.stream) {
            return { model: "mock/sova-test-model", choices: [{ message: { content } }], usage };
        }
        // Streaming: a few words at a time, like a real model.
        const pieces = content.match(/\S+\s*|\s+/g) || [content];
        const delay = /longreply/i.test(last) ? 60 : 12;
        return (async function* () {
            for (let i = 0; i < pieces.length; i += 3) {
                await wait(delay, signal);
                if (/stream-fail/i.test(last) && i >= 9) throw Object.assign(new Error("mock mid-stream outage"), { statusCode: 503 });
                yield { id: "mock", model: "mock/sova-test-model", choices: [{ index: 0, delta: { content: pieces.slice(i, i + 3).join("") }, finishReason: null }] };
            }
            yield { id: "mock", model: "mock/sova-test-model", choices: [{ index: 0, delta: {}, finishReason: "stop" }], usage };
        })();
    };
}

// ---- web search stand-in (only when no real Tavily key is given) ----
// "searchdown" in the question makes the search fail; "searchstall" makes it slower than the limit.
if (!useRealSearch) {
    const { searchProvider } = await load("src/service/webSearch.js");
    searchProvider.search = async (query, { signal }) => {
        const delay = /searchstall/i.test(query) ? 10000 : 300;
        await new Promise((resolve, reject) => {
            const t = setTimeout(resolve, delay);
            signal?.addEventListener("abort", () => { clearTimeout(t); reject(new Error("aborted")); }, { once: true });
        });
        if (/searchdown/i.test(query)) throw new Error("mock search outage");
        return [
            { title: "Mock News: today's headlines", url: "https://news.example.com/today", content: `Mock result about: ${query}` },
            { title: "Mock Encyclopedia", url: "https://wiki.example.org/topic", content: "Background facts for the test." },
            { title: "Insecure link (dropped)", url: "http://insecure.example.com", content: "should never be shown" },
        ];
    };
}// ---- weather service stand-in (Open-Meteo), so tests never depend on the internet ----
{
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
        const href = String(url);
        const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
        if (href.startsWith("https://geocoding-api.open-meteo.com/")) {
            const name = new URL(href).searchParams.get("name") || "";
            return reply(/nowhere/i.test(name) ? { results: [] } : { results: [{ name, admin1: "Test State", country: "Testland", latitude: 1, longitude: 2 }] });
        }
        if (href.startsWith("https://api.open-meteo.com/")) {
            return reply({
                current: { time: "2026-12-30T12:00", temperature_2m: 27, apparent_temperature: 28, relative_humidity_2m: 50, wind_speed_10m: 10, weather_code: 2, precipitation: 0 },
                daily: { weather_code: [2, 61, 1], temperature_2m_max: [30, 26, 29], temperature_2m_min: [18, 17, 18], precipitation_probability_max: [10, 80, 5], sunrise: ["2026-12-30T07:00"], sunset: ["2026-12-30T18:00"] }
            });
        }
        return realFetch(url, options);
    };
}// ---- Google sign-in stand-in (tests only): "test-google|<sub>|<email>|<verified>|<name>" ----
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
