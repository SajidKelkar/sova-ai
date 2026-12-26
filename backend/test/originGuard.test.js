import test from "node:test";
import assert from "node:assert/strict";
import { createOriginGuard } from "../src/middlewares/originGuard.js";

const guard = createOriginGuard(["https://sova-ai-assistant.vercel.app", "http://localhost:5173"]);

function run(method, origin) {
    return new Promise((resolve) => {
        const req = { method, get: (name) => (name.toLowerCase() === "origin" ? origin : undefined) };
        const res = {
            statusCode: 200,
            status(code) { this.statusCode = code; return this; },
            json(body) { resolve({ status: this.statusCode, body }); },
        };
        guard(req, res, () => resolve({ status: 200, next: true }));
    });
}

test("requests from our own frontend go through", async () => {
    assert.equal((await run("POST", "https://sova-ai-assistant.vercel.app")).next, true);
    assert.equal((await run("DELETE", "http://localhost:5173")).next, true);
    assert.equal((await run("POST", "https://sova-ai-assistant.vercel.app/")).next, true);
});

test("state-changing requests started by another website are refused", async () => {
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
        const result = await run(method, "https://evil.example");
        assert.equal(result.status, 403, method);
    }
    assert.equal((await run("POST", "null")).status, 403, "sandboxed pages send Origin: null");
});

test("reading is never blocked (CORS already hides the response)", async () => {
    assert.equal((await run("GET", "https://evil.example")).next, true);
    assert.equal((await run("OPTIONS", "https://evil.example")).next, true);
});

test("clients without an Origin header (curl, servers) are allowed", async () => {
    assert.equal((await run("POST", undefined)).next, true);
});

test("outside production any localhost port is allowed, in production it is not", async () => {
    const devGuard = createOriginGuard(["http://localhost:5173"], { allowAnyLocalhost: true });
    const prodGuard = createOriginGuard(["https://sova-ai-assistant.vercel.app"]);
    const call = (g, origin) => new Promise((resolve) => {
        const req = { method: "POST", get: () => origin };
        const res = { status() { return this; }, json() { resolve("blocked"); } };
        g(req, res, () => resolve("allowed"));
    });
    assert.equal(await call(devGuard, "http://localhost:5174"), "allowed");
    assert.equal(await call(devGuard, "http://127.0.0.1:3001"), "allowed");
    assert.equal(await call(devGuard, "http://localhost.evil.example"), "blocked");
    assert.equal(await call(prodGuard, "http://localhost:5173"), "blocked");
});