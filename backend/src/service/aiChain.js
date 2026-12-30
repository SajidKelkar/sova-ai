// The fallback chain: OpenRouter first, then every other provider that has a key configured
// (Gemini, Groq, Cloudflare Workers AI). If a provider fails before the user has seen any text
// (busy, out of free quota, down, misconfigured), the next one answers. Once text has been sent,
// a failure is final: switching models halfway would mix two different answers.
//
// Providers without a key are simply skipped, so the chain works with only OpenRouter configured.
import { streamAiResponse } from "./openRouterService.js";
import { streamOpenAiCompatible } from "./openAiCompatible.js";

const env = (name) => process.env[name]?.trim() || "";

// How long a provider may take to start when another one can take over. Kept short so a stuck
// provider does not leave the user waiting; the last provider in the chain gets the full time.
const positiveInteger = (name, fallback) => {
    const value = Number(process.env[name]);
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
};
const FALLBACK_FIRST_DATA_MS = positiveInteger("AI_FALLBACK_FIRST_DATA_MS", 20_000);
const LAST_FIRST_DATA_MS = positiveInteger("OPENROUTER_TIMEOUT_MS", 50_000);
// With a backup available, a provider must start writing words within this time (thinking counts
// as no words), so a slow reasoning model hands over instead of keeping the user waiting.
const FALLBACK_FIRST_WORDS_MS = positiveInteger("AI_FALLBACK_FIRST_WORDS_MS", 15_000);
// A provider that said "too many requests" or "out of credit" is skipped for a while, so every
// message does not first wait for a provider that is known to be exhausted.
const COOLDOWN_MS = positiveInteger("AI_PROVIDER_COOLDOWN_MS", 60_000);
const MAX_COOLDOWN_MS = 10 * 60_000;
const cooldownUntil = new Map();

/** The other providers, in order, built from the environment each time (keys can be added on Render without a code change). */
export const configuredFallbackProviders = () => {
    const providers = [];
    if (env("GEMINI_API_KEY")) {
        providers.push({
            name: "gemini",
            url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
            apiKey: env("GEMINI_API_KEY"),
            model: env("GEMINI_MODEL") || "gemini-3.1-flash-lite",
            streamUsage: false
        });
    }
    if (env("GROQ_API_KEY")) {
        providers.push({
            name: "groq",
            url: "https://api.groq.com/openai/v1/chat/completions",
            apiKey: env("GROQ_API_KEY"),
            model: env("GROQ_MODEL") || "openai/gpt-oss-120b",
            streamUsage: true
        });
    }
    if (env("CLOUDFLARE_ACCOUNT_ID") && env("CLOUDFLARE_API_TOKEN")) {
        // The account id becomes part of the URL, so only a plain id is accepted.
        const accountId = env("CLOUDFLARE_ACCOUNT_ID");
        if (/^[a-f0-9]{32}$/i.test(accountId)) {
            providers.push({
                name: "cloudflare",
                url: `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`,
                apiKey: env("CLOUDFLARE_API_TOKEN"),
                model: env("CLOUDFLARE_MODEL") || "@cf/google/gemma-4-26b-a4b-it",
                streamUsage: false
            });
        }
    }
    return providers;
};

const isCoolingDown = (name) => (cooldownUntil.get(name) || 0) > Date.now();

const noteFailure = (name, error) => {
    const status = error?.statusCode;
    // A model that does not exist (any more) will not come back soon: skip it for the longest time.
    if (status === 404 || status === 410) {
        cooldownUntil.set(name, Date.now() + MAX_COOLDOWN_MS);
        return;
    }
    if (status === 429 || status === 402) {
        const retryAfterMs = Number(error?.retryAfter) > 0 ? error.retryAfter * 1000 : COOLDOWN_MS;
        cooldownUntil.set(name, Date.now() + Math.min(retryAfterMs, MAX_COOLDOWN_MS));
    }
};

// Some OpenAI-style providers (Gemini in particular) accept only one system message, at the start.
// The prompt has more (instructions, a summary, web results right before the question), so for them
// all system text is merged into one first message, in order. The conversation itself is unchanged.
export const withSingleSystemMessage = (messages) => {
    const system = messages.filter((m) => m.role === "system").map((m) => m.content);
    const rest = messages.filter((m) => m.role !== "system");
    return system.length ? [{ role: "system", content: system.join("\n\n") }, ...rest] : rest;
};

// Providers that can look at images (in OpenAI's image_url format). The others get the text only,
// with a note that an image was attached, so they say they cannot see it instead of guessing.
const SEES_IMAGES = new Set(["gemini"]);
export const hasImages = (messages) => messages.some((m) => Array.isArray(m.content));
export const withoutImages = (messages) =>
    messages.map((m) => {
        if (!Array.isArray(m.content)) return m;
        const text = m.content.filter((p) => p.type === "text").map((p) => p.text).join("\n\n");
        const count = m.content.filter((p) => p.type === "image_url").length;
        const note = `[The user attached ${count === 1 ? "an image" : `${count} images`} that you cannot see. Say that you could not view ${count === 1 ? "it" : "them"} right now, and ask the user to describe ${count === 1 ? "it" : "them"} or try again in a moment.]`;
        return { ...m, content: `${text}\n\n${note}` };
    });

// A short, safe description of a failure (provider and status only: no message text, no keys).
const describeAttempt = (name, error) => {
    const kind =
        error?.statusCode ||
        { RequestTimeoutError: "timeout", ConnectionError: "connection", EmptyAiResponseError: "empty" }[error?.name] ||
        "error";
    return `${name}:${kind}`;
};

/** For tests: forget which providers are cooling down. */
export const resetProviderCooldowns = () => cooldownUntil.clear();

/**
 * Streams a reply through the chain. Same contract as streamAiResponse:
 * resolves with { aiReply, model, usage, stopped, provider }.
 * `model` is the OpenRouter model of the chat; OPENROUTER_MODEL (if set) replaces it, which lets
 * you pick one good free model instead of the random "openrouter/free" router.
 */
export const streamWithFallback = async ({ model, messages, signal, onDelta }) => {
    const withImages = hasImages(messages);
    const textOnly = withImages ? withoutImages(messages) : messages;
    const messagesFor = (name) => (SEES_IMAGES.has(name) ? messages : textOnly);
    const steps = [
        {
            name: "openrouter",
            run: (firstDataTimeoutMs, forward, firstWordsTimeoutMs) =>
                streamAiResponse({ model: env("OPENROUTER_MODEL") || model, messages: messagesFor("openrouter"), signal, onDelta: forward, firstDataTimeoutMs, firstWordsTimeoutMs })
        },
        ...configuredFallbackProviders().map((provider) => ({
            name: provider.name,
            run: (firstDataTimeoutMs, forward, firstWordsTimeoutMs) =>
                streamOpenAiCompatible({
                    ...provider,
                    messages: withSingleSystemMessage(messagesFor(provider.name)),
                    signal,
                    onDelta: forward,
                    firstDataTimeoutMs,
                    firstWordsTimeoutMs
                })
        }))
    ];

    // Order: AI_PROVIDER_ORDER (comma-separated names) if set, otherwise Gemini first when it has a key
    // (fast, good answers on its free tier), then OpenRouter, Groq and Cloudflare. Unknown names are
    // ignored and providers not named keep their place after the named ones.
    const order = (env("AI_PROVIDER_ORDER") || "gemini,openrouter,groq,cloudflare")
        .split(",")
        .map((name) => name.trim().toLowerCase())
        .filter(Boolean);
    // A message with images goes to a provider that can see them first.
    const rank = (name) =>
        withImages && SEES_IMAGES.has(name) ? -1 : order.includes(name) ? order.indexOf(name) : order.length;
    const sorted = [...steps].sort((a, b) => rank(a.name) - rank(b.name));

    // Providers that are cooling down go to the back, but are still tried if nothing else works.
    const ordered = [...sorted.filter((s) => !isCoolingDown(s.name)), ...sorted.filter((s) => isCoolingDown(s.name))];

    let sentAnything = false;
    const forward = (piece) => {
        sentAnything = true;
        onDelta?.(piece);
    };

    let lastError;
    const attempts = [];
    for (let index = 0; index < ordered.length; index += 1) {
        const step = ordered[index];
        const isLast = index === ordered.length - 1;
        try {
            const result = await step.run(
                isLast ? LAST_FIRST_DATA_MS : FALLBACK_FIRST_DATA_MS,
                forward,
                isLast ? undefined : FALLBACK_FIRST_WORDS_MS
            );
            return { ...result, provider: step.name };
        } catch (error) {
            lastError = error;
            attempts.push(describeAttempt(step.name, error));
            noteFailure(step.name, error);
            if (sentAnything || signal?.aborted) throw Object.assign(error, { attempts });
            if (!isLast) {
                console.warn(`AI provider ${step.name} failed (${error?.statusCode || error?.name || "error"}); trying the next one.`);
            }
        }
    }
    throw Object.assign(lastError, { attempts });
};
