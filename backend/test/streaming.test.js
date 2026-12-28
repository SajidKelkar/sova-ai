import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.OPENROUTER_API_KEY = "test-key";
// Short limits so the timeout tests run quickly.
process.env.OPENROUTER_TIMEOUT_MS = "600";
process.env.OPENROUTER_STREAM_IDLE_MS = "300";

const { default: openRouter } = await import("../src/config/openRouter.js");
const { OpenRouter } = await import("@openrouter/sdk");
const { streamAiResponse, describeAiError, EmptyAiResponseError } = await import(
    "../src/service/openRouterService.js"
);

const messages = [{ role: "user", content: "hi" }];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chunk = (content, extra = {}) => ({
    id: "c1",
    object: "chat.completion.chunk",
    created: 1,
    model: "vendor/model:free",
    choices: [{ index: 0, delta: { content }, finishReason: null }],
    ...extra,
});

const withSend = async (send, run) => {
    const original = openRouter.chat.send;
    openRouter.chat.send = send;
    try {
        return await run();
    } finally {
        openRouter.chat.send = original;
    }
};

// A mocked stream that honours the abort signal like the real SDK does.
const streamOf = (pieces, { delayMs = 0, failAfter = -1, usage } = {}) => async (_req, options) =>
    (async function* () {
        for (let i = 0; i < pieces.length; i += 1) {
            if (delayMs) await sleep(delayMs);
            if (options?.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "RequestAbortedError" });
            if (i === failAfter) throw Object.assign(new Error("boom"), { statusCode: 503 });
            yield chunk(pieces[i]);
        }
        yield { ...chunk(""), choices: [{ index: 0, delta: {}, finishReason: "stop" }], usage };
    })();

test("streams pieces in order and returns the full reply with usage", async () => {
    const seen = [];
    const usage = { promptTokens: 3, completionTokens: 4, totalTokens: 7 };
    const result = await withSend(streamOf(["Hel", "lo", " world"], { usage }), () =>
        streamAiResponse({ model: "m", messages, onDelta: (t) => seen.push(t) })
    );
    assert.deepEqual(seen, ["Hel", "lo", " world"]);
    assert.equal(result.aiReply, "Hello world");
    assert.equal(result.stopped, false);
    assert.equal(result.model, "vendor/model:free");
    assert.deepEqual(result.usage, usage);
});

test("asks the provider for a stream with usage", async () => {
    let request;
    await withSend(async (req, opts) => {
        request = { req, opts };
        return streamOf(["ok"])(req, opts);
    }, () => streamAiResponse({ model: "m", messages }));
    assert.equal(request.req.chatRequest.stream, true);
    assert.deepEqual(request.req.chatRequest.streamOptions, { includeUsage: true });
    assert.ok(request.opts.signal instanceof AbortSignal);
});

test("estimates usage when the stream reports none", async () => {
    const result = await withSend(streamOf(["Some answer"]), () => streamAiResponse({ model: "m", messages }));
    assert.ok(result.usage.totalTokens > 0);
});

test("Stop keeps the text written so far", async () => {
    const stop = new AbortController();
    const seen = [];
    const result = await withSend(streamOf(["a", "b", "c", "d", "e"], { delayMs: 40 }), () =>
        streamAiResponse({
            model: "m",
            messages,
            signal: stop.signal,
            onDelta: (t) => {
                seen.push(t);
                if (seen.length === 2) stop.abort();
            },
        })
    );
    assert.equal(result.stopped, true);
    assert.equal(result.aiReply, "ab");
    assert.ok(result.usage.totalTokens > 0, "a stopped reply still counts its tokens");
});

test("Stop before the first word returns an empty stopped result", async () => {
    const stop = new AbortController();
    stop.abort();
    const result = await withSend(streamOf(["never"]), () =>
        streamAiResponse({ model: "m", messages, signal: stop.signal })
    );
    assert.equal(result.stopped, true);
    assert.equal(result.aiReply, "");
});

test("retries a failure that happens before any text was sent", async () => {
    let calls = 0;
    const result = await withSend(async (req, opts) => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error("busy"), { statusCode: 503 });
        return streamOf(["fine"])(req, opts);
    }, () => streamAiResponse({ model: "m", messages }));
    assert.equal(calls, 2);
    assert.equal(result.aiReply, "fine");
});

test("never retries after text was sent (the user would see it twice)", async () => {
    let calls = 0;
    await assert.rejects(
        withSend(async (req, opts) => {
            calls += 1;
            return streamOf(["one", "two", "three"], { failAfter: 2 })(req, opts);
        }, () => streamAiResponse({ model: "m", messages })),
        (error) => error.statusCode === 503
    );
    assert.equal(calls, 1);
});

test("an empty stream is retried and then reported as empty", async () => {
    let calls = 0;
    await assert.rejects(
        withSend(async (req, opts) => {
            calls += 1;
            return streamOf([])(req, opts);
        }, () => streamAiResponse({ model: "m", messages })),
        EmptyAiResponseError
    );
    assert.equal(calls, 2);
});

test("an error chunk inside the stream fails the reply", async () => {
    await assert.rejects(
        withSend(async () => (async function* () {
            yield chunk("partial");
            yield { ...chunk(""), error: { code: 502, message: "provider died" } };
        })(), () => streamAiResponse({ model: "m", messages })),
        (error) => error.statusCode === 502
    );
});

test("a model that never starts answering times out with a 'took too long' error", async () => {
    const error = await withSend(async (_req, options) => new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "RequestAbortedError" })));
    }), () => streamAiResponse({ model: "m", messages }).catch((e) => e));
    assert.equal(describeAiError(error).status, 504);
});

test("a stream that goes quiet halfway times out", async () => {
    const error = await withSend(async (_req, options) => (async function* () {
        yield chunk("start");
        await new Promise((_resolve, reject) => {
            options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "RequestAbortedError" })));
        });
    })(), () => streamAiResponse({ model: "m", messages }).catch((e) => e));
    assert.equal(describeAiError(error).status, 504);
});

// ---- The real SDK against a local server that speaks OpenRouter's stream format ----

const startFakeOpenRouter = (handler) => new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve(server));
});

const sse = (res, data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
const wireChunk = (content, extra = {}) => ({
    id: "c1",
    object: "chat.completion.chunk",
    created: 1,
    model: "vendor/real:free",
    choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
    ...extra,
});

test("real SDK: parses an OpenRouter stream, including usage", async () => {
    let body;
    const server = await startFakeOpenRouter((req, res) => {
        let raw = "";
        req.on("data", (d) => { raw += d; });
        req.on("end", async () => {
            body = JSON.parse(raw);
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write(": OPENROUTER PROCESSING\n\n");
            for (const piece of ["Hi", " there", "!"]) {
                sse(res, wireChunk(piece));
                await sleep(5);
            }
            sse(res, {
                ...wireChunk(""),
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 },
            });
            res.end("data: [DONE]\n\n");
        });
    });
    const sdk = new OpenRouter({ apiKey: "k", serverURL: `http://127.0.0.1:${server.address().port}/api/v1` });
    try {
        const seen = [];
        const result = await withSend((req, opts) => sdk.chat.send(req, opts), () =>
            streamAiResponse({ model: "m", messages, onDelta: (t) => seen.push(t) })
        );
        assert.deepEqual(seen, ["Hi", " there", "!"]);
        assert.equal(result.aiReply, "Hi there!");
        assert.equal(result.model, "vendor/real:free");
        assert.deepEqual(result.usage, { promptTokens: 11, completionTokens: 3, totalTokens: 14 });
        assert.equal(body.stream, true);
        assert.deepEqual(body.stream_options, { include_usage: true });
    } finally {
        server.closeAllConnections();
        server.close();
    }
});

test("real SDK: Stop aborts the provider request and keeps the partial text", async () => {
    let providerSawClose = false;
    const server = await startFakeOpenRouter((req, res) => {
        req.resume();
        req.on("end", async () => {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.on("close", () => { providerSawClose = true; });
            for (let i = 0; i < 50 && !res.destroyed; i += 1) {
                sse(res, wireChunk(`w${i} `));
                await sleep(30);
            }
            if (!res.destroyed) res.end("data: [DONE]\n\n");
        });
    });
    const sdk = new OpenRouter({ apiKey: "k", serverURL: `http://127.0.0.1:${server.address().port}/api/v1` });
    try {
        const stop = new AbortController();
        let count = 0;
        const result = await withSend((req, opts) => sdk.chat.send(req, opts), () =>
            streamAiResponse({
                model: "m",
                messages,
                signal: stop.signal,
                onDelta: () => {
                    count += 1;
                    if (count === 3) stop.abort();
                },
            })
        );
        assert.equal(result.stopped, true);
        assert.equal(result.aiReply, "w0 w1 w2 ");
        await sleep(100);
        assert.equal(providerSawClose, true, "the provider connection is closed, so no more tokens are generated");
    } finally {
        server.closeAllConnections();
        server.close();
    }
});
