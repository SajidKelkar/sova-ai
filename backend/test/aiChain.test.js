import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.OPENROUTER_API_KEY = "test-key";
process.env.AI_FALLBACK_FIRST_DATA_MS = "400";
process.env.OPENROUTER_STREAM_IDLE_MS = "300";
process.env.AI_FALLBACK_FIRST_WORDS_MS = "500";

const { default: openRouter } = await import("../src/config/openRouter.js");
const { streamOpenAiCompatible } = await import("../src/service/openAiCompatible.js");
const { streamWithFallback, configuredFallbackProviders, resetProviderCooldowns, withSingleSystemMessage } = await import("../src/service/aiChain.js");
const { describeAiError, EmptyAiResponseError } = await import("../src/service/openRouterService.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const messages = [{ role: "user", content: "hi" }];

// A local server speaking the OpenAI streaming format. `handler(req, res, body)` decides the reply.
const startServer = (handler) => new Promise((resolve) => {
    const server = http.createServer((req, res) => {
        let raw = "";
        req.on("data", (d) => { raw += d; });
        req.on("end", () => handler(req, res, raw ? JSON.parse(raw) : {}));
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
});
const urlOf = (server) => `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
const close = (server) => { server.closeAllConnections(); server.close(); };
const sseReply = async (res, pieces, { usage, delayMs = 0 } = {}) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const piece of pieces) {
        if (res.destroyed) return;
        res.write(`data: ${JSON.stringify({ model: "fake/model", choices: [{ index: 0, delta: { content: piece } }] })}\n\n`);
        if (delayMs) await sleep(delayMs);
    }
    if (usage) res.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
    res.end("data: [DONE]\n\n");
};

// OpenRouter is replaced by a stand-in for the chain tests.
const withOpenRouter = async (send, run) => {
    const original = openRouter.chat.send;
    openRouter.chat.send = send;
    try { return await run(); } finally { openRouter.chat.send = original; }
};
const openRouterFails = (statusCode) => async () => { throw Object.assign(new Error("fail"), { statusCode }); };
const openRouterStreams = (pieces) => async () => (async function* () {
    for (const p of pieces) yield { model: "or/model", choices: [{ index: 0, delta: { content: p } }] };
})();

const withEnv = async (vars, run) => {
    const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    Object.assign(process.env, vars);
    resetProviderCooldowns();
    try { return await run(); } finally {
        for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
        resetProviderCooldowns();
    }
};

// ---- the OpenAI-compatible client ----

test("client: streams pieces, model and usage; sends a bearer key and the stream flag", async () => {
    let seen;
    const server = await startServer((req, res, body) => {
        seen = { auth: req.headers.authorization, body };
        sseReply(res, ["Hel", "lo"], { usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } });
    });
    try {
        const pieces = [];
        const result = await streamOpenAiCompatible({ url: urlOf(server), apiKey: "secret", model: "m", messages, streamUsage: true, onDelta: (p) => pieces.push(p), firstDataTimeoutMs: 1000 });
        assert.deepEqual(pieces, ["Hel", "lo"]);
        assert.equal(result.aiReply, "Hello");
        assert.equal(result.model, "fake/model");
        assert.deepEqual(result.usage, { promptTokens: 4, completionTokens: 2, totalTokens: 6 });
        assert.equal(seen.auth, "Bearer secret");
        assert.equal(seen.body.stream, true);
        assert.deepEqual(seen.body.stream_options, { include_usage: true });
    } finally { close(server); }
});

test("client: an error status keeps its code (and never contains the key)", async () => {
    const server = await startServer((_req, res) => { res.writeHead(429, { "retry-after": "7" }); res.end("{\"error\":\"rate limited\"}"); });
    try {
        const error = await streamOpenAiCompatible({ url: urlOf(server), apiKey: "secret-key-123", model: "m", messages, firstDataTimeoutMs: 1000 }).catch((e) => e);
        assert.equal(error.statusCode, 429);
        assert.equal(error.retryAfter, 7);
        assert.doesNotMatch(String(error.message), /secret-key-123/);
        assert.equal(describeAiError(error).status, 503);
    } finally { close(server); }
});

test("client: a provider that never starts times out", async () => {
    const server = await startServer(() => {}); // never answers
    try {
        const error = await streamOpenAiCompatible({ url: urlOf(server), apiKey: "k", model: "m", messages, firstDataTimeoutMs: 200 }).catch((e) => e);
        assert.equal(describeAiError(error).status, 504);
    } finally { close(server); }
});

test("client: an empty stream is an empty reply", async () => {
    const server = await startServer((_req, res) => sseReply(res, []));
    try {
        await assert.rejects(streamOpenAiCompatible({ url: urlOf(server), apiKey: "k", model: "m", messages, firstDataTimeoutMs: 1000 }), EmptyAiResponseError);
    } finally { close(server); }
});

test("client: Stop keeps the text so far and closes the connection", async () => {
    let closed = false;
    const server = await startServer((_req, res) => { res.on("close", () => { closed = true; }); sseReply(res, Array.from({ length: 40 }, (_, i) => `w${i} `), { delayMs: 30 }); });
    try {
        const stop = new AbortController();
        let n = 0;
        const result = await streamOpenAiCompatible({ url: urlOf(server), apiKey: "k", model: "m", messages, signal: stop.signal, onDelta: () => { n += 1; if (n === 3) stop.abort(); }, firstDataTimeoutMs: 1000 });
        assert.equal(result.stopped, true);
        assert.equal(result.aiReply, "w0 w1 w2 ");
        await sleep(100);
        assert.equal(closed, true);
    } finally { close(server); }
});

test("client: a network failure becomes a connection error", async () => {
    const error = await streamOpenAiCompatible({ url: "http://127.0.0.1:1/v1/chat/completions", apiKey: "k", model: "m", messages, firstDataTimeoutMs: 1000 }).catch((e) => e);
    assert.equal(error.name, "ConnectionError");
});

// ---- provider configuration ----

test("providers without a key are skipped", async () => {
    await withEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "", CLOUDFLARE_ACCOUNT_ID: "", CLOUDFLARE_API_TOKEN: "" }, async () => {
        assert.deepEqual(configuredFallbackProviders(), []);
    });
    await withEnv({ GEMINI_API_KEY: "g", GROQ_API_KEY: "q", CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef", CLOUDFLARE_API_TOKEN: "c" }, async () => {
        assert.deepEqual(configuredFallbackProviders().map((p) => p.name), ["gemini", "groq", "cloudflare"]);
    });
});

test("a malformed Cloudflare account id is refused (it becomes part of the URL)", async () => {
    await withEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "", CLOUDFLARE_ACCOUNT_ID: "../../evil", CLOUDFLARE_API_TOKEN: "c" }, async () => {
        assert.deepEqual(configuredFallbackProviders(), []);
    });
});

// ---- the chain ----
// The real provider URLs are pointed at local servers through a test-only override of fetch.
const routeFetch = async (routes, run) => {
    const original = globalThis.fetch;
    globalThis.fetch = (url, options) => {
        for (const [prefix, target] of Object.entries(routes)) {
            if (String(url).startsWith(prefix)) return original(target, options);
        }
        return original(url, options);
    };
    try { return await run(); } finally { globalThis.fetch = original; }
};
const GROQ = "https://api.groq.com/";
const GEMINI = "https://generativelanguage.googleapis.com/";

test("chain: OpenRouter answers when it works (others not called)", async () => {
    let groqCalled = false;
    const groq = await startServer((_req, res) => { groqCalled = true; sseReply(res, ["groq"]); });
    try {
        await withEnv({ GROQ_API_KEY: "q", GEMINI_API_KEY: "" }, () => routeFetch({ [GROQ]: urlOf(groq) }, async () => {
            const result = await withOpenRouter(openRouterStreams(["from ", "openrouter"]), () => streamWithFallback({ model: "openrouter/free", messages }));
            assert.equal(result.aiReply, "from openrouter");
            assert.equal(result.provider, "openrouter");
            assert.equal(groqCalled, false);
        }));
    } finally { close(groq); }
});

test("chain: when OpenRouter is busy, the next provider answers", async () => {
    const groq = await startServer((_req, res) => sseReply(res, ["groq ", "answer"]));
    try {
        await withEnv({ GROQ_API_KEY: "q", GEMINI_API_KEY: "" }, () => routeFetch({ [GROQ]: urlOf(groq) }, async () => {
            const pieces = [];
            const result = await withOpenRouter(openRouterFails(429), () => streamWithFallback({ model: "m", messages, onDelta: (p) => pieces.push(p) }));
            assert.equal(result.provider, "groq");
            assert.equal(result.aiReply, "groq answer");
            assert.deepEqual(pieces, ["groq ", "answer"]);
        }));
    } finally { close(groq); }
});

test("chain: a provider that is out of quota is skipped on the next message", async () => {
    let openRouterCalls = 0;
    const groq = await startServer((_req, res) => sseReply(res, ["ok"]));
    try {
        await withEnv({ GROQ_API_KEY: "q", GEMINI_API_KEY: "" }, () => routeFetch({ [GROQ]: urlOf(groq) }, async () => {
            const busy = async () => { openRouterCalls += 1; throw Object.assign(new Error("busy"), { statusCode: 429 }); };
            await withOpenRouter(busy, () => streamWithFallback({ model: "m", messages }));
            const callsAfterFirst = openRouterCalls;
            const second = await withOpenRouter(busy, () => streamWithFallback({ model: "m", messages }));
            assert.equal(second.provider, "groq");
            assert.equal(openRouterCalls, callsAfterFirst, "OpenRouter is not asked again while cooling down");
        }));
    } finally { close(groq); }
});

test("chain: a failure after text was shown is final (no second answer mixed in)", async () => {
    let groqCalled = false;
    const groq = await startServer((_req, res) => { groqCalled = true; sseReply(res, ["groq"]); });
    try {
        await withEnv({ GROQ_API_KEY: "q", GEMINI_API_KEY: "" }, () => routeFetch({ [GROQ]: urlOf(groq) }, async () => {
            const halfway = async () => (async function* () {
                yield { choices: [{ index: 0, delta: { content: "partial" } }] };
                throw Object.assign(new Error("mid-stream"), { statusCode: 503 });
            })();
            await assert.rejects(withOpenRouter(halfway, () => streamWithFallback({ model: "m", messages })), (e) => e.statusCode === 503);
            assert.equal(groqCalled, false);
        }));
    } finally { close(groq); }
});

test("chain: all providers failing reports the last error", async () => {
    const gemini = await startServer((_req, res) => { res.writeHead(503); res.end(); });
    const groq = await startServer((_req, res) => { res.writeHead(500); res.end(); });
    try {
        await withEnv({ GEMINI_API_KEY: "g", GROQ_API_KEY: "q" }, () => routeFetch({ [GEMINI]: urlOf(gemini), [GROQ]: urlOf(groq) }, async () => {
            const error = await withOpenRouter(openRouterFails(503), () => streamWithFallback({ model: "m", messages })).catch((e) => e);
            assert.equal(error.statusCode, 500);
            assert.equal(describeAiError(error).status, 502);
        }));
    } finally { close(gemini); close(groq); }
});

test("chain: Stop during the first provider does not start another one", async () => {
    let groqCalled = false;
    const groq = await startServer((_req, res) => { groqCalled = true; sseReply(res, ["x"]); });
    try {
        await withEnv({ GROQ_API_KEY: "q", GEMINI_API_KEY: "" }, () => routeFetch({ [GROQ]: urlOf(groq) }, async () => {
            const stop = new AbortController();
            stop.abort();
            const result = await withOpenRouter(openRouterStreams(["never"]), () => streamWithFallback({ model: "m", messages, signal: stop.signal }));
            assert.equal(result.stopped, true);
            assert.equal(groqCalled, false);
        }));
    } finally { close(groq); }
});

test("chain: OPENROUTER_MODEL replaces the random free router", async () => {
    let requested;
    await withEnv({ OPENROUTER_MODEL: "vendor/good-model:free", GEMINI_API_KEY: "", GROQ_API_KEY: "" }, async () => {
        await withOpenRouter(async (req) => { requested = req.chatRequest.model; return openRouterStreams(["ok"])(); }, () => streamWithFallback({ model: "openrouter/free", messages }));
    });
    assert.equal(requested, "vendor/good-model:free");
});

test("chain: a model that only 'thinks' for too long hands over to the next provider", async () => {
    const groq = await startServer((_req, res) => sseReply(res, ["fast ", "answer"]));
    try {
        await withEnv({ GROQ_API_KEY: "q", GEMINI_API_KEY: "" }, () => routeFetch({ [GROQ]: urlOf(groq) }, async () => {
            // Reasoning chunks every 100 ms (so it never goes quiet), but no words for a long time.
            const thinker = async (_req, options) => (async function* () {
                for (let i = 0; i < 50; i += 1) {
                    if (options?.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "RequestAbortedError" });
                    await sleep(100);
                    yield { choices: [{ index: 0, delta: { reasoning: "hmm " } }] };
                }
                yield { choices: [{ index: 0, delta: { content: "too late" } }] };
            })();
            const started = Date.now();
            const result = await withOpenRouter(thinker, () => streamWithFallback({ model: "m", messages }));
            assert.equal(result.provider, "groq");
            assert.equal(result.aiReply, "fast answer");
            assert.ok(Date.now() - started < 2500, `${Date.now() - started}ms`);
        }));
    } finally { close(groq); }
});

test("chain: the last provider may think as long as it needs (no words cap)", async () => {
    await withEnv({ GROQ_API_KEY: "", GEMINI_API_KEY: "" }, async () => {
        const slowThinker = async () => (async function* () {
            for (let i = 0; i < 8; i += 1) { await sleep(100); yield { choices: [{ index: 0, delta: { reasoning: "hmm " } }] }; }
            yield { choices: [{ index: 0, delta: { content: "worth the wait" } }] };
        })();
        const result = await withOpenRouter(slowThinker, () => streamWithFallback({ model: "m", messages }));
        assert.equal(result.aiReply, "worth the wait");
    });
});

test("backup providers get one system message at the start, with all instructions in order", async () => {
    const prompt = [
        { role: "system", content: "rules" },
        { role: "system", content: "summary" },
        { role: "user", content: "old question" },
        { role: "assistant", content: "old answer" },
        { role: "system", content: "web results" },
        { role: "user", content: "new question" }
    ];
    assert.deepEqual(withSingleSystemMessage(prompt), [
        { role: "system", content: "rules\n\nsummary\n\nweb results" },
        { role: "user", content: "old question" },
        { role: "assistant", content: "old answer" },
        { role: "user", content: "new question" }
    ]);
    let received;
    const groq = await startServer((_req, res, body) => { received = body.messages; sseReply(res, ["ok"]); });
    try {
        await withEnv({ GROQ_API_KEY: "q", GEMINI_API_KEY: "" }, () => routeFetch({ [GROQ]: urlOf(groq) }, async () => {
            await withOpenRouter(openRouterFails(503), () => streamWithFallback({ model: "m", messages: prompt }));
        }));
    } finally { close(groq); }
    assert.equal(received.filter((m) => m.role === "system").length, 1);
    assert.equal(received[0].role, "system");
});

test("when every provider fails, the error lists what was tried (names and codes only)", async () => {
    const groq = await startServer((_req, res) => { res.writeHead(400); res.end("bad request with secret detail"); });
    try {
        await withEnv({ GROQ_API_KEY: "q", GEMINI_API_KEY: "" }, () => routeFetch({ [GROQ]: urlOf(groq) }, async () => {
            const error = await withOpenRouter(openRouterFails(503), () => streamWithFallback({ model: "m", messages })).catch((e) => e);
            assert.deepEqual(error.attempts, ["openrouter:503", "groq:400"]);
        }));
    } finally { close(groq); }
});

test("a retired model (404/410) is skipped on the next messages", async () => {
    let geminiCalls = 0;
    const gemini = await startServer((_req, res) => { geminiCalls += 1; res.writeHead(410); res.end(); });
    const groq = await startServer((_req, res) => sseReply(res, ["ok"]));
    try {
        await withEnv({ GEMINI_API_KEY: "g", GROQ_API_KEY: "q" }, () => routeFetch({ [GEMINI]: urlOf(gemini), [GROQ]: urlOf(groq) }, async () => {
            await withOpenRouter(openRouterFails(503), () => streamWithFallback({ model: "m", messages }));
            await withOpenRouter(openRouterFails(503), () => streamWithFallback({ model: "m", messages }));
            assert.equal(geminiCalls, 1, "asked once, then skipped");
        }));
    } finally { close(gemini); close(groq); }
});

test("Gemini answers first when it has a key; AI_PROVIDER_ORDER can change that", async () => {
    let openRouterCalled = false;
    const gemini = await startServer((_req, res) => sseReply(res, ["from gemini"]));
    try {
        await withEnv({ GEMINI_API_KEY: "g", GROQ_API_KEY: "", AI_PROVIDER_ORDER: "" }, () => routeFetch({ [GEMINI]: urlOf(gemini) }, async () => {
            const first = await withOpenRouter(async () => { openRouterCalled = true; return openRouterStreams(["or"])(); }, () => streamWithFallback({ model: "m", messages }));
            assert.equal(first.provider, "gemini");
            assert.equal(openRouterCalled, false);
        }));
        await withEnv({ GEMINI_API_KEY: "g", GROQ_API_KEY: "", AI_PROVIDER_ORDER: "openrouter, gemini" }, () => routeFetch({ [GEMINI]: urlOf(gemini) }, async () => {
            const second = await withOpenRouter(openRouterStreams(["from openrouter"]), () => streamWithFallback({ model: "m", messages }));
            assert.equal(second.provider, "openrouter");
        }));
    } finally { close(gemini); }
});

test("client: the last chunk is kept even without a final newline", async () => {
    const server = await startServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hello " } }] })}\n\n`);
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "world" } }] })}`); // no newline
    });
    try {
        const result = await streamOpenAiCompatible({ url: urlOf(server), apiKey: "k", model: "m", messages, firstDataTimeoutMs: 1000 });
        assert.equal(result.aiReply, "Hello world");
    } finally { close(server); }
});

// ---- images: only providers that can see them get the picture ----
const imageMessages = [
    { role: "system", content: "rules" },
    { role: "user", content: [{ type: "text", text: "What is this?" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }
];
// Gemini's address is fixed, so fetch is stubbed for it. Returns what Gemini was sent.
const withGeminiStub = async (respond, run) => {
    const realFetch = globalThis.fetch;
    const seen = [];
    globalThis.fetch = async (url, options) => {
        if (!String(url).startsWith("https://generativelanguage.googleapis.com/")) return realFetch(url, options);
        seen.push(JSON.parse(options.body));
        return respond();
    };
    try { await run(seen); } finally { globalThis.fetch = realFetch; }
};
const sseResponse = (text) => new Response(
    `data: ${JSON.stringify({ model: "gemini-test", choices: [{ index: 0, delta: { content: text } }] })}\n\ndata: [DONE]\n\n`,
    { status: 200, headers: { "Content-Type": "text/event-stream" } }
);

test("chain: a message with an image goes to Gemini first, with the picture", async () => {
    await withEnv({ GEMINI_API_KEY: "g", AI_PROVIDER_ORDER: "openrouter,gemini" }, () =>
        withGeminiStub(() => sseResponse("A cat."), async (seen) => {
            let openRouterCalled = false;
            const result = await withOpenRouter(async () => { openRouterCalled = true; throw new Error("should not be asked"); }, () =>
                streamWithFallback({ model: "m", messages: imageMessages })
            );
            assert.equal(result.provider, "gemini");
            assert.equal(result.aiReply, "A cat.");
            assert.equal(openRouterCalled, false);
            const user = seen[0].messages.find((m) => m.role === "user");
            assert.ok(Array.isArray(user.content));
            assert.equal(user.content[1].image_url.url, "data:image/png;base64,AAAA");
        })
    );
});

test("chain: text-only messages keep the configured order", async () => {
    await withEnv({ GEMINI_API_KEY: "g", AI_PROVIDER_ORDER: "openrouter,gemini" }, () =>
        withGeminiStub(() => sseResponse("from gemini"), async (seen) => {
            const result = await withOpenRouter(openRouterStreams(["from openrouter"]), () =>
                streamWithFallback({ model: "m", messages })
            );
            assert.equal(result.provider, "openrouter");
            assert.equal(seen.length, 0);
        })
    );
});

test("chain: if Gemini fails, the next provider gets a note instead of the image", async () => {
    await withEnv({ GEMINI_API_KEY: "g", AI_PROVIDER_ORDER: "gemini,openrouter" }, () =>
        withGeminiStub(() => new Response("busy", { status: 503 }), async () => {
            let sent;
            const result = await withOpenRouter(async (request) => { sent = request.chatRequest.messages; return openRouterStreams(["I cannot see it."])(); }, () =>
                streamWithFallback({ model: "m", messages: imageMessages })
            );
            assert.equal(result.provider, "openrouter");
            const user = sent.find((m) => m.role === "user");
            assert.equal(typeof user.content, "string");
            assert.match(user.content, /^What is this\?\n\n\[The user attached an image that you cannot see/);
            assert.doesNotMatch(JSON.stringify(sent), /base64/);
        })
    );
});
