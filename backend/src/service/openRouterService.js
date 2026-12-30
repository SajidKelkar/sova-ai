import openRouter from "../config/openRouter.js";

const positiveInteger = (name, fallback) => {
    const value = Number(process.env[name]);
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
};

export const REQUEST_TIMEOUT_MS = positiveInteger("OPENROUTER_TIMEOUT_MS", 50_000);
// Optional cap on the length of a reply. Unset by default because reasoning models count
// their hidden reasoning against this limit and can end up returning an empty answer.
const MAX_OUTPUT_TOKENS = positiveInteger("MAX_OUTPUT_TOKENS", 0);

const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 800;
// Only retry quick failures. A slow failure already used most of the time a user will wait.
const RETRY_DEADLINE_MS = 25_000;
const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);

export class EmptyAiResponseError extends Error {
    constructor() {
        super("OpenRouter returned an empty assistant response");
        this.name = "EmptyAiResponseError";
    }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const isRetryableAiError = (error) =>
    error instanceof EmptyAiResponseError ||
    error?.name === "ConnectionError" ||
    (typeof error?.statusCode === "number" && RETRYABLE_STATUS_CODES.has(error.statusCode));

// Turns a provider failure into the HTTP status and message sent to the client.
// 401/403 are never forwarded: the frontend treats them as "your session expired".
export const describeAiError = (error) => {
    if (error?.name === "RequestTimeoutError") {
        return {
            status: 504,
            message: "The AI model took too long to respond. Please try again."
        };
    }

    const statusCode = error?.statusCode;

    if (statusCode === 429 || statusCode === 503 || statusCode === 502 || statusCode === 504) {
        return {
            status: 503,
            message: "The AI model is busy right now. Please try again in a moment."
        };
    }

    if (error instanceof EmptyAiResponseError) {
        return {
            status: 502,
            message: "The AI model returned an empty reply. Please try again."
        };
    }

    return {
        status: 502,
        message: "Unable to generate an AI reply right now. Please try again."
    };
};

const estimateTokens = (text) => Math.ceil(text.length / 4);

// Reads the token usage the provider reported. Some providers omit it; then it is estimated so the
// reply is not counted as free against the user's token limit.
// Roughly what one image costs on Gemini. Counting its base64 data as text would be ~1000x too much.
const IMAGE_TOKENS = 258;
const estimateMessageTokens = (content) =>
    Array.isArray(content)
        ? content.reduce((sum, part) => sum + (part?.type === "text" ? estimateTokens(part.text || "") : IMAGE_TOKENS), 0)
        : estimateTokens(content || "");

export const normalizeUsage = (usage, messages, aiReply) => {
    let promptTokens = usage?.promptTokens ?? usage?.prompt_tokens ?? 0;
    let completionTokens = usage?.completionTokens ?? usage?.completion_tokens ?? 0;
    let totalTokens = usage?.totalTokens ?? usage?.total_tokens ?? promptTokens + completionTokens;

    if (!(totalTokens > 0)) {
        promptTokens = messages.reduce((sum, message) => sum + estimateMessageTokens(message.content), 0);
        completionTokens = estimateTokens(aiReply);
        totalTokens = promptTokens + completionTokens;
    }

    return { promptTokens, completionTokens, totalTokens };
};

const requestOnce = async ({ model, messages }) => {
    const completion = await openRouter.chat.send(
        {
            chatRequest: {
                model,
                messages,
                ...(MAX_OUTPUT_TOKENS ? { maxTokens: MAX_OUTPUT_TOKENS } : {})
            }
        },
        { timeoutMs: REQUEST_TIMEOUT_MS }
    );

    const message = completion.choices?.[0]?.message;
    const content = message?.content ?? message?.refusal;

    const aiReply = typeof content === "string"
        ? content
        : Array.isArray(content)
            ? content
                .filter((part) => part?.type === "text" && typeof part.text === "string")
                .map((part) => part.text)
                .join("")
            : "";

    if (!aiReply.trim()) {
        throw new EmptyAiResponseError();
    }

    return {
        aiReply,
        model: typeof completion.model === "string" ? completion.model : model,
        usage: normalizeUsage(completion.usage, messages, aiReply)
    };
};

export const generateAiResponse = async ({ model, messages }) => {
    const startedAt = Date.now();

    for (let attempt = 1; ; attempt += 1) {
        try {
            return await requestOnce({ model, messages });
        } catch (error) {
            const canRetry =
                attempt < MAX_ATTEMPTS &&
                isRetryableAiError(error) &&
                Date.now() - startedAt < RETRY_DEADLINE_MS;

            if (!canRetry) {
                throw error;
            }

            await sleep(RETRY_DELAY_MS);
        }
    }
};

// ---- Streaming ----
// While streaming, the reply is forwarded word by word, so a slow model no longer means a long
// blank wait. Three limits keep a stalled stream from hanging a request forever:
//  - the first words must arrive within REQUEST_TIMEOUT_MS (models can take a while to start),
//  - after that, the stream may go quiet for at most STREAM_IDLE_TIMEOUT_MS,
//  - and the whole reply may take at most STREAM_MAX_MS.
export const STREAM_IDLE_TIMEOUT_MS = positiveInteger("OPENROUTER_STREAM_IDLE_MS", 30_000);
export const STREAM_MAX_MS = positiveInteger("OPENROUTER_STREAM_MAX_MS", 180_000);

// Named like the SDK's own timeout error, so describeAiError reports it as "took too long".
export class AiStreamTimeoutError extends Error {
    constructor() {
        super("The AI stream stopped sending data in time");
        this.name = "RequestTimeoutError";
    }
}

const streamOnce = async ({ model, messages, signal, onDelta, firstDataTimeoutMs = REQUEST_TIMEOUT_MS, firstWordsTimeoutMs }) => {
    // One controller for this attempt. It is aborted by the caller's signal (the user pressed Stop
    // or closed the page) or by one of the timers below.
    const controller = new AbortController();
    let timedOut = false;
    const timeOut = () => {
        timedOut = true;
        controller.abort();
    };
    let idleTimer = setTimeout(timeOut, firstDataTimeoutMs);
    const hardTimer = setTimeout(timeOut, STREAM_MAX_MS);
    // Reasoning models can think silently for a long time. When another provider can take over, the
    // first words must come within this time, thinking or not.
    let wordsTimer = firstWordsTimeoutMs ? setTimeout(timeOut, firstWordsTimeoutMs) : 0;
    const forwardAbort = () => controller.abort();
    signal?.addEventListener("abort", forwardAbort, { once: true });

    let text = "";
    let usage;
    let responseModel = model;
    let iterator;

    const stoppedResult = () => ({
        aiReply: text,
        model: responseModel,
        usage: normalizeUsage(usage, messages, text),
        stopped: true
    });

    try {
        if (signal?.aborted) return stoppedResult();

        const stream = await openRouter.chat.send(
            {
                chatRequest: {
                    model,
                    messages,
                    stream: true,
                    streamOptions: { includeUsage: true },
                    ...(MAX_OUTPUT_TOKENS ? { maxTokens: MAX_OUTPUT_TOKENS } : {})
                }
            },
            { signal: controller.signal }
        );

        // Each read races the abort signal: the SDK does not reliably end a stream that is
        // already flowing, and a stalled provider would otherwise block the read forever.
        iterator = stream[Symbol.asyncIterator]();
        const aborted = new Promise((_resolve, reject) => {
            const fail = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
            if (controller.signal.aborted) fail();
            else controller.signal.addEventListener("abort", fail, { once: true });
        });
        aborted.catch(() => {}); // Handled through the race below.

        for (;;) {
            const { value: chunk, done } = await Promise.race([iterator.next(), aborted]);
            if (done) break;
            // Providers report failures that happen mid-stream inside a chunk.
            if (chunk?.error) {
                throw Object.assign(new Error(chunk.error.message || "AI stream error"), {
                    statusCode: chunk.error.code
                });
            }
            if (typeof chunk?.model === "string" && chunk.model) responseModel = chunk.model;
            if (chunk?.usage) usage = chunk.usage;
            // Any data counts as activity: reasoning models send their thinking before the words.
            clearTimeout(idleTimer);
            idleTimer = setTimeout(timeOut, STREAM_IDLE_TIMEOUT_MS);

            const choice = chunk?.choices?.[0];
            const piece = choice?.delta?.content;
            if (typeof piece === "string" && piece.length > 0) {
                text += piece;
                onDelta?.(piece);
                clearTimeout(wordsTimer);
                wordsTimer = 0;
            }
            if (choice?.finishReason === "error") {
                throw Object.assign(new Error("The AI provider ended the reply with an error"), {
                    statusCode: 502
                });
            }
        }
    } catch (error) {
        // Stop pressed / page closed: keep whatever was written so far.
        if (signal?.aborted) return stoppedResult();
        if (timedOut) throw new AiStreamTimeoutError();
        throw error;
    } finally {
        clearTimeout(idleTimer);
        clearTimeout(hardTimer);
        clearTimeout(wordsTimer);
        signal?.removeEventListener("abort", forwardAbort);
        // Cancels the stream if it was not read to the end (Stop, timeout or an error chunk). That
        // closes the connection to the provider, so it stops generating (and billing) tokens nobody
        // will read. On a finished stream both calls do nothing.
        iterator?.return?.().catch(() => {});
        controller.abort();
    }

    if (signal?.aborted) return stoppedResult();
    if (!text.trim()) throw new EmptyAiResponseError();

    return {
        aiReply: text,
        model: responseModel,
        usage: normalizeUsage(usage, messages, text),
        stopped: false
    };
};

/**
 * Streams a reply. `onDelta(text)` is called for every new piece of the answer.
 * Resolves with { aiReply, model, usage, stopped }. `stopped` is true when `signal` was aborted;
 * aiReply then holds the part written so far (possibly empty).
 * A failed attempt is retried only if nothing was sent to the user yet, so a retry can never
 * repeat or mix up text the user already sees.
 */
export const streamAiResponse = async ({ model, messages, signal, onDelta, firstDataTimeoutMs, firstWordsTimeoutMs }) => {
    const startedAt = Date.now();
    let sentAnything = false;
    const forward = (piece) => {
        sentAnything = true;
        onDelta?.(piece);
    };

    for (let attempt = 1; ; attempt += 1) {
        try {
            return await streamOnce({ model, messages, signal, onDelta: forward, firstDataTimeoutMs, firstWordsTimeoutMs });
        } catch (error) {
            const canRetry =
                !sentAnything &&
                !signal?.aborted &&
                attempt < MAX_ATTEMPTS &&
                isRetryableAiError(error) &&
                Date.now() - startedAt < RETRY_DEADLINE_MS;

            if (!canRetry) {
                throw error;
            }

            await sleep(RETRY_DELAY_MS);
        }
    }
};