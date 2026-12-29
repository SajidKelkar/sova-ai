import test from "node:test";
import assert from "node:assert/strict";

process.env.OPENROUTER_API_KEY = "test-key";
const { redisClient } = await import("../src/config/redis.js");
const { default: User } = await import("../src/models/user.model.js");
const { default: sendPrefetch, takePrefetched } = await import("../src/middlewares/sendPrefetch.js");
const { default: messageRateLimiter } = await import("../src/middlewares/messageRateLimiter.js");

// Stand-ins for Redis and MongoDB that count calls and answer slowly, like a distant database.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let counts = new Map();
redisClient.multi = () => {
    const ops = [];
    const chain = {
        incr(k) { ops.push(async () => { const v = (counts.get(k) || 0) + 1; counts.set(k, v); return v; }); return chain; },
        ttl() { ops.push(async () => 30); return chain; },
        get(k) { ops.push(async () => (k.startsWith("token-usage") ? "5" : null)); return chain; },
        async exec() { await sleep(100); const out = []; for (const op of ops) out.push(await op()); return out; }
    };
    return chain;
};
redisClient.expire = async () => 1;
const originalFindById = User.findById;
User.findById = () => ({ select: async () => { await sleep(100); return { _id: "u1", usage: {} }; } });

const response = () => {
    const res = { statusCode: 200, body: null, headers: {} };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; return res; };
    res.set = (name, value) => { res.headers[name] = value; return res; };
    return res;
};

test("the three send checks are started together (one wait instead of three)", async () => {
    counts = new Map();
    const req = { method: "POST", userId: "u1" };
    const started = Date.now();
    sendPrefetch(req, response(), () => {});
    const [limit, user, usage] = await Promise.all([takePrefetched(req, "messageLimit"), takePrefetched(req, "user"), takePrefetched(req, "usage")]);
    assert.ok(Date.now() - started < 180, `${Date.now() - started}ms`);
    assert.equal(limit.value.count, 1);
    assert.equal(user.value._id, "u1");
    assert.deepEqual(usage.value, ["5", 30]);
});

test("the message limit uses the prefetched count and still refuses when over the limit", async () => {
    counts = new Map([["rate-limit:message:u2", 12]]);
    const req = { method: "POST", userId: "u2" };
    sendPrefetch(req, response(), () => {});
    const res = response();
    let passed = false;
    await messageRateLimiter(req, res, () => { passed = true; });
    assert.equal(passed, false);
    assert.equal(res.statusCode, 429);
    assert.equal(counts.get("rate-limit:message:u2"), 13, "counted once, not twice");
});

test("nothing is prefetched for reading (GET) requests", () => {
    const req = { method: "GET", userId: "u1" };
    sendPrefetch(req, response(), () => {});
    assert.equal(req.prefetched, undefined);
});

test("a failed prefetch is reported to the check that uses it, never as an unhandled rejection", async () => {
    const saved = redisClient.multi;
    redisClient.multi = () => ({ incr() { return this; }, ttl() { return this; }, get() { return this; }, exec: async () => { throw new Error("redis down"); } });
    try {
        const req = { method: "POST", userId: "u3" };
        sendPrefetch(req, response(), () => {});
        await sleep(150); // let it fail while nothing is waiting for it
        await assert.rejects(takePrefetched(req, "usage"), /redis down/);
        const res = response();
        await messageRateLimiter(req, res, () => {});
        assert.equal(res.statusCode, 503);
    } finally {
        redisClient.multi = saved;
    }
});

test.after(() => { User.findById = originalFindById; });
