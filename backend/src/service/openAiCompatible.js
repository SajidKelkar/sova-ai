// Streams a chat reply from any provider that speaks OpenAI's chat-completions format
// (Gemini, Groq and Cloudflare Workers AI all do). Same result shape and the same timeout rules as
// the OpenRouter stream, so the fallback chain can treat every provider alike.
import {
    AiStreamTimeoutError,
    EmptyAiResponseError,
    normalizeUsage,
    STREAM_IDLE_TIMEOUT_MS,
    STREAM_MAX_MS
} from "./openRouterService.js";

const MAX_ERROR_BODY_CHARS = 500;

/**
 * @param {object} options
 * @param {string} options.url        Full chat-completions URL.
 * @param {string} options.apiKey     Sent as a Bearer token (never logged).
 * @param {string} options.model
 * @param {Array}  options.messages
 * @param {boolean} [options.streamUsage]  Ask for token usage in the stream (not every provider supports it).
 * @param {AbortSignal} [options.signal]   Aborted when the user presses Stop.
 * @param {(piece: string) => void} [options.onDelta]
 * @param {number} options.firstDataTimeoutMs  How long the provider may take to start.
 * @returns {Promise<{aiReply: string, model: string, usage: object, stopped: boolean}>}
 */
export const streamOpenAiCompatible = async ({
    url,
    apiKey,
    model,
    messages,
    streamUsage = false,
    signal,
    onDelta,
    firstDataTimeoutMs,
    firstWordsTimeoutMs
}) => {
    const controller = new AbortController();
    let timedOut = false;
    const timeOut = () => {
        timedOut = true;
        controller.abort();
    };
    let idleTimer = setTimeout(timeOut, firstDataTimeoutMs);
    const hardTimer = setTimeout(timeOut, STREAM_MAX_MS);
    // See openRouterService: a silent "thinking" model hands over to the next provider in time.
    let wordsTimer = firstWordsTimeoutMs ? setTimeout(timeOut, firstWordsTimeoutMs) : 0;
    const forwardAbort = () => controller.abort();
    signal?.addEventListener("abort", forwardAbort, { once: true });

    let text = "";
    let usage;
    let responseModel = model;
    let reader;
    const result = (stopped) => ({
        aiReply: text,
        model: responseModel,
        usage: normalizeUsage(usage, messages, text),
        stopped
    });

    try {
        if (signal?.aborted) return result(true);

        const response = await fetch(url, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json",
                Accept: "text/event-stream"
            },
            body: JSON.stringify({
                model,
                messages,
                stream: true,
                ...(streamUsage ? { stream_options: { include_usage: true } } : {})
            }),
            signal: controller.signal
        });

        if (!response.ok || !response.body) {
            const body = await response.text().catch(() => "");
            throw Object.assign(new Error(`Provider answered ${response.status}: ${body.slice(0, MAX_ERROR_BODY_CHARS)}`), {
                statusCode: response.status,
                retryAfter: Number(response.headers.get("retry-after")) || undefined
            });
        }

        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let finished = false;

        // Server-Sent Events: one "data: ..." line per chunk. Returns true at the end marker.
        const handleLine = (rawLine) => {
            const line = rawLine.trim();
            if (!line.startsWith("data:")) return false;
            const data = line.slice(5).trim();
            if (data === "[DONE]") return true;
            let chunk;
            try {
                chunk = JSON.parse(data);
            } catch {
                return false; // A partial or malformed chunk is skipped, not fatal.
            }
            if (chunk?.error) {
                throw Object.assign(new Error(chunk.error.message || "AI stream error"), {
                    statusCode: Number(chunk.error.code) || 502
                });
            }
            if (typeof chunk?.model === "string" && chunk.model) responseModel = chunk.model;
            if (chunk?.usage) usage = chunk.usage;
            const piece = chunk?.choices?.[0]?.delta?.content;
            if (typeof piece === "string" && piece.length > 0) {
                text += piece;
                onDelta?.(piece);
                clearTimeout(wordsTimer);
                wordsTimer = 0;
            }
            return false;
        };

        while (!finished) {
            const { value, done } = await reader.read();
            if (done) {
                // A provider may close the stream without a final newline: read that last line too.
                if (buffer) handleLine(buffer + decoder.decode());
                break;
            }
            clearTimeout(idleTimer);
            idleTimer = setTimeout(timeOut, STREAM_IDLE_TIMEOUT_MS);
            buffer += decoder.decode(value, { stream: true });

            let newline;
            while (!finished && (newline = buffer.indexOf("\n")) !== -1) {
                const line = buffer.slice(0, newline);
                buffer = buffer.slice(newline + 1);
                finished = handleLine(line);
            }
        }
    } catch (error) {
        if (signal?.aborted) return result(true);
        if (timedOut) throw new AiStreamTimeoutError();
        if (error?.statusCode) throw error;
        // Network failures (DNS, reset connection) look like the SDK's connection errors.
        throw Object.assign(new Error(error?.message || "Connection to the AI provider failed"), {
            name: "ConnectionError"
        });
    } finally {
        clearTimeout(idleTimer);
        clearTimeout(hardTimer);
        clearTimeout(wordsTimer);
        signal?.removeEventListener("abort", forwardAbort);
        // Closes the connection if the stream was not read to the end, so the provider stops generating.
        reader?.cancel().catch(() => {});
        controller.abort();
    }

    if (signal?.aborted) return result(true);
    if (!text.trim()) throw new EmptyAiResponseError();
    return result(false);
};
