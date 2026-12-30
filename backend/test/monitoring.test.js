import test from "node:test";
import assert from "node:assert/strict";

delete process.env.SENTRY_DSN;
const { initMonitoring, reportError, flushMonitoring, scrubEvent } = await import("../src/config/monitoring.js");

test("monitoring: off without SENTRY_DSN, and reporting is then a no-op", async () => {
    assert.equal(await initMonitoring(), false);
    assert.doesNotThrow(() => reportError(new Error("x"), "test"));
    await flushMonitoring(10);
});

test("monitoring: private data is removed before a report is sent", () => {
    const event = scrubEvent({
        request: {
            url: "https://api.example/api/message/abc",
            data: '{"content":"my secret message","password":"hunter2"}',
            cookies: { token: "jwt" },
            query_string: "email=a@b.c",
            headers: { Cookie: "token=jwt", authorization: "Bearer x", "user-agent": "test" }
        },
        user: { email: "a@b.c", ip_address: "1.2.3.4" }
    });
    assert.equal(event.request.data, undefined);
    assert.equal(event.request.cookies, undefined);
    assert.equal(event.request.query_string, undefined);
    assert.deepEqual(event.request.headers, { "user-agent": "test" });
    assert.equal(event.user, undefined);
    assert.equal(event.request.url, "https://api.example/api/message/abc");
});

test("monitoring: events without a request pass through", () => {
    const event = scrubEvent({ message: "boom" });
    assert.equal(event.message, "boom");
});
