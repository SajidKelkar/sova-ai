import Chat from "../models/chat.model.js";
import Message from "../models/message.model.js";
import User from "../models/user.model.js";
import mongoose from "mongoose";
import { generateAiResponse, describeAiError, STREAM_MAX_MS } from "../service/openRouterService.js";
import { streamWithFallback } from "../service/aiChain.js";
import { buildWebContext, decideSearch, publicSources, runWebSearch } from "../service/webSearch.js";
import { isWeatherQuestion, lookUpWeather } from "../service/weather.js";
import { updateSummaryIfNeeded } from "../service/summaryService.js";
import { buildMessagesForAI } from "../utils/chatContext.js";
import { redisClient } from "../config/redis.js";
import { isAllowedModel, resolveChatModel } from "../config/models.js";
import { makeTopic } from "../utils/topic.js";
import { acquireLock, releaseLock } from "../utils/chatLock.js";
import { planReplacement } from "../utils/replaceExchange.js";
import { reportError } from "../config/monitoring.js";
import { attachmentsToStore, describeAttachments, readAttachments } from "../utils/attachments.js";

// At most this many unsummarized messages are loaded for the prompt.
const MAX_HISTORY_MESSAGES = 60;
const MAX_CONTENT_CHARS = 20000;
// Longer than the slowest possible reply (a full stream plus saving it), so the lock never expires
// while a reply is still being written, but a crashed request cannot block a chat for long.
// The worst case: a web search, three providers that each give up after their start limit, then the
// last one writing for the full STREAM_MAX_MS, plus saving.
const SEND_LOCK_SECONDS = Math.ceil((STREAM_MAX_MS + 4 * 20_000 + 10_000) / 1000) + 60;
// A comment line sent while the model is thinking, so proxies do not close a quiet connection.
const STREAM_PING_MS = 15_000;

export const getMessage = async (req,res) =>{
    try{
        const{chatId} = req.params;

        if(!chatId){
            return res.status(400).json({
                message: "chatId not provided"
            })
        }

        if(!mongoose.Types.ObjectId.isValid(chatId)){
                return res.status(400).json({
                    message: "chat id not valid"
                })
            }

        const chat = await Chat.findOne({
            _id: chatId,
            userId: req.user._id
        }).select("_id").lean();

        if(!chat){
            return res.status(404).json({
                message: "chat not found"
            })
        }

        // Reading your own messages does not depend on which models are currently enabled.
        // The text of attached documents stays on the server (it is only for the model).
        const message = await Message.find({
            chatId: chatId,
            userId: req.user._id
        }).sort({ createdAt: 1, _id: 1 }).select("-attachments.text").lean();

        res.status(200).json({
            message: "Messages fetched seccessfull",
            msg: message
        })
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "Internal server error"
        })
    }
}

// ---- Shared steps of sending a message ----

/**
 * Validates the request, finds (or prepares) the chat and builds the prompt.
 * Returns { fail: { status, message } } when the request cannot be served.
 */
const prepareSend = async (req) => {
    const { chatId } = req.params;
    const { content, model, webSearch, timeZone, replace } = req.body || {};
    const normalizedContent = typeof content === "string" ? content.trim() : "";

    const read = readAttachments(req.body?.attachments);
    if (read.error) {
        return { fail: { status: 400, message: read.error } };
    }
    const { attachments } = read;

    if (!normalizedContent && attachments.length === 0) {
        return { fail: { status: 400, message: "content required" } };
    }
    if (normalizedContent.length > MAX_CONTENT_CHARS) {
        return { fail: { status: 413, message: `content must be ${MAX_CONTENT_CHARS} characters or fewer` } };
    }

    let chat;
    let isNewChat = false;
    let latestMessages = [];

    if (chatId) {
        if (!mongoose.Types.ObjectId.isValid(chatId)) {
            return { fail: { status: 400, message: "chat id not valid" } };
        }
        // The chat and its newest messages are read at the same time (one wait instead of three).
        // Messages are filtered by the user too, so nothing leaks even before ownership is confirmed.
        [chat, latestMessages] = await Promise.all([
            Chat.findOne({ _id: chatId, userId: req.user._id }),
            Message.find({ chatId, userId: req.user._id })
                .sort({ createdAt: -1, _id: -1 })
                .limit(MAX_HISTORY_MESSAGES)
                .select("role content sources attachments")
                .lean()
        ]);
        if (!chat) {
            return { fail: { status: 404, message: "chat not found" } };
        }
    } else {
        if (replace !== undefined) {
            return { fail: { status: 400, message: "only a message in an existing chat can be replaced" } };
        }
        if (typeof model !== "string" || !isAllowedModel(model.trim())) {
            return { fail: { status: 400, message: "model is missing or not enabled for this application" } };
        }
        // Not saved yet: a new chat is stored together with its first reply, so a failed reply
        // never leaves an empty chat behind.
        chat = new Chat({
            userId: req.user._id,
            model: model.trim(),
            topic: makeTopic(normalizedContent || describeAttachments(attachments))
        });
        isNewChat = true;
    }

    // Regenerate or edit: the latest exchange is replaced by the new one (see replaceExchange.js).
    let replaceIds = null;
    let resetSummary = false;
    if (replace !== undefined) {
        replaceIds = typeof replace === "string" && mongoose.Types.ObjectId.isValid(replace)
            ? planReplacement(latestMessages, replace)
            : null;
        if (!replaceIds) {
            return { fail: { status: 422, message: "Only your latest message can be edited or regenerated. Please reload the chat." } };
        }
        latestMessages = latestMessages.slice(replaceIds.length);
    }

    // A chat created with a model that is no longer enabled keeps working on the default model.
    const modelToUse = resolveChatModel(chat.model);

    let oldMessages = [];
    if (!isNewChat) {
        // The chat counts its own messages, so no separate count query is needed (very old chats
        // without the counter are counted once).
        let totalMessages = chat.messageCount > 0
            ? chat.messageCount
            : await Message.countDocuments({ chatId: chat._id, userId: req.user._id });
        let summarized = chat.summarizedTillMessageNumber || 0;
        if (replaceIds) {
            totalMessages = Math.max(0, totalMessages - replaceIds.length);
            // The summary already covers a message that is being replaced: it is dropped and rebuilt
            // later, so the old message cannot leak into the new answer.
            if (summarized > totalMessages) {
                resetSummary = true;
                summarized = 0;
            }
        }
        // Only messages that are not in the summary yet, and at most the latest MAX_HISTORY_MESSAGES.
        const wanted = Math.min(MAX_HISTORY_MESSAGES, totalMessages - summarized);
        if (wanted > 0) {
            // Loaded newest first above; back into reading order.
            oldMessages = latestMessages.slice(0, wanted).reverse();
        }
    }

    // The prompt is built later (buildPrompt), once it is known whether web results are added.
    return {
        chat,
        isNewChat,
        modelToUse,
        content: normalizedContent,
        attachments,
        oldMessages,
        replaceIds,
        resetSummary,
        forceSearch: webSearch === true,
        timeZone
    };
};

const buildPrompt = (req, prepared, webContext = "") =>
    buildMessagesForAI({
        // Only the summary is read from the chat here.
        chat: prepared.resetSummary ? { summary: "" } : prepared.chat,
        oldMessages: prepared.oldMessages,
        currentMessage: prepared.content,
        currentAttachments: prepared.attachments,
        preferences: req.user.preferences,
        webContext,
        timeZone: prepared.timeZone
    });

/**
 * Stores the user's message and the reply in one transaction and counts the tokens.
 * Returns the saved messages, the chat's title and the user's new token total.
 */
const saveExchange = async (req, { chat, isNewChat, modelToUse, content, attachments = [], replaceIds, resetSummary }, { aiReply, usage }, sources = []) => {
    const session = await mongoose.startSession();
    let committed;
    const removing = replaceIds?.length ?? 0;

    try {
        committed = await session.withTransaction(async () => {
            if (isNewChat) {
                await chat.save({ session });
            }

            // Regenerate or edit: the old exchange goes in the same transaction the new one is saved
            // in, so the chat never ends up with both or neither.
            if (removing > 0) {
                const removed = await Message.deleteMany(
                    { _id: { $in: replaceIds }, chatId: chat._id, userId: req.user._id },
                    { session }
                );
                if (removed.deletedCount !== removing) {
                    throw new Error("The message to replace no longer exists");
                }
            }

            const [userMessage, assistantMessage] = await Message.create([
                {
                    userId: req.user._id,
                    chatId: chat._id,
                    role: "user",
                    content,
                    ...(attachments.length ? { attachments: attachmentsToStore(attachments) } : {})
                },
                {
                    userId: req.user._id,
                    chatId: chat._id,
                    role: "assistant",
                    content: aiReply,
                    usage,
                    ...(sources.length ? { sources } : {})
                }
            ], { session, ordered: true });

            const chatUpdate = {
                $inc: {
                    messageCount: 2 - removing,
                    "usage.promptTokens": usage.promptTokens,
                    "usage.completionTokens": usage.completionTokens,
                    "usage.totalTokens": usage.totalTokens
                }
            };

            // The chat keeps the model it was created with (for example the "openrouter/free"
            // router) instead of being pinned to whichever model happened to answer.
            const chatSet = {};
            if (modelToUse !== chat.model) chatSet.model = modelToUse;
            if (chat.topic === "New Chat") chatSet.topic = makeTopic(content || describeAttachments(attachments));
            if (removing > 0) {
                // A summary being written right now may include the replaced messages. Releasing its
                // lock makes that summary's save fail harmlessly; it is redone after a later message.
                chatSet.summaryLockId = null;
                chatSet.summaryLockExpiresAt = null;
            }
            if (resetSummary) {
                chatSet.summary = "";
                chatSet.summarizedTillMessageNumber = 0;
                chatSet.summaryUpdatedAt = null;
            }
            if (Object.keys(chatSet).length > 0) chatUpdate.$set = chatSet;

            const chatResult = await Chat.updateOne(
                { _id: chat._id, userId: req.user._id },
                chatUpdate,
                { session }
            );
            if (chatResult.matchedCount !== 1) {
                throw new Error("Chat no longer exists");
            }

            const updatedUser = await User.findByIdAndUpdate(
                req.user._id,
                {
                    $inc: {
                        "usage.tokenUsed": usage.totalTokens,
                        "usage.totalTokenUsed": usage.totalTokens
                    }
                },
                { returnDocument: "after", session }
            );
            if (!updatedUser) {
                throw new Error("User no longer exists");
            }

            return {
                userMessage,
                assistantMessage,
                topic: chatSet.topic ?? chat.topic,
                tokenUsed: updatedUser.usage.tokenUsed
            };
        });
    } finally {
        try {
            await session.endSession();
        } catch (error) {
            console.error("MongoDB session cleanup failed:", error);
        }
    }

    // Redis holds the fast copy of the usage counter that the token-limit check reads.
    let tokenUsed = committed.tokenUsed;
    try {
        tokenUsed = await redisClient.incrBy(req.tokenUsageKey, usage.totalTokens);
    } catch (error) {
        console.error("Redis token usage update failed after message commit:", error);
    }

    return { ...committed, tokenUsed };
};

// The body of a successful reply: the same fields for the JSON answer and the stream's "done" event.
const replyPayload = (req, prepared, saved, { aiReply, usage, model, provider }) => ({
    message: "Message sent successfully",
    // Which service and model wrote the reply (useful to compare speed and quality).
    provider,
    model,
    chatId: prepared.chat._id,
    topic: saved.topic,
    reply: aiReply,
    usage,
    tokenUsed: saved.tokenUsed,
    tokenLimit: req.user.usage.tokenLimit,
    userMessage: saved.userMessage,
    assistantMessage: saved.assistantMessage
});

const summarizeLater = (chatId) => {
    updateSummaryIfNeeded(chatId).catch((error) => {
        console.log("Summary update error:", error);
    });
};

const logAiFailure = (error) => {
    console.error(
        "AI response generation failed:",
        error instanceof Error ? `${error.name}: ${error.message}` : "Unknown OpenRouter error"
    );
};

// Browsers that can show the reply while it is written ask for a stream with this header.
// Everything else (older pages, scripts, tests) gets the complete reply as JSON, as before.
const wantsStream = (req) => /\btext\/event-stream\b/.test(req.get("accept") || "");

// ---- Complete reply as JSON ----

const sendJsonReply = async (req, res, prepared) => {
    let result;
    try {
        result = await generateAiResponse({ model: prepared.modelToUse, messages: buildPrompt(req, prepared) });
    } catch (error) {
        logAiFailure(error);
        const { status, message } = describeAiError(error);
        return res.status(status).json({ message });
    }

    const saved = await saveExchange(req, prepared, result);
    res.status(201).json(replyPayload(req, prepared, saved, result));
    summarizeLater(prepared.chat._id);
};

// ---- Streamed reply (Server-Sent Events) ----
// Events, each a JSON object:
//   meta    { chatId, isNewChat }   right away
//   status  { stage: "searching" }  a web search started (only for messages that need one)
//   sources { sources: [{title,url}] }  the pages the reply is based on
//   delta   { t }                    each new piece of the reply
//   done  { ...replyPayload, stopped }  after the reply was saved
//   error { status, message }      the reply failed; nothing was saved
// If the user presses Stop (closes the connection), the part written so far is saved, so the chat
// history matches what they saw. A reply stopped before any text arrived is not saved at all.

const sendStreamedReply = async (req, res, prepared) => {
    res.status(200).set({
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        // Tells nginx-style proxies not to buffer the stream.
        "X-Accel-Buffering": "no"
    });
    res.flushHeaders();

    const isOpen = () => !res.writableEnded && !res.destroyed;
    const send = (event, data) => {
        if (isOpen()) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const ping = setInterval(() => {
        if (isOpen()) res.write(": ping\n\n");
    }, STREAM_PING_MS);

    const stop = new AbortController();
    const onClose = () => {
        if (!res.writableFinished) stop.abort();
    };
    res.on("close", onClose);

    const finish = () => {
        clearInterval(ping);
        res.off("close", onClose);
        if (isOpen()) res.end();
    };

    // A new chat is saved right away, so it shows in the sidebar (and survives a refresh) while its
    // first reply is still being written. If that reply fails, or is stopped before any text, the
    // empty chat is removed again.
    const createdChat = prepared.isNewChat;
    let saved = null;
    let chatLockToken = null;
    const chatLockKey = `chat-lock:${prepared.chat._id}`;

    // The new chat is saved (and locked, so another tab cannot send to it meanwhile) at the same time
    // as the search and the AI work, instead of making the user wait for it first. Its id is known
    // already, so the browser can show it at once.
    let chatReady = Promise.resolve();
    if (createdChat) {
        prepared.isNewChat = false; // saveExchange must not insert it a second time
        chatReady = Promise.all([
            prepared.chat.save(),
            acquireLock(chatLockKey, SEND_LOCK_SECONDS).then((token) => {
                chatLockToken = token;
            })
        ]);
        chatReady.catch(() => {}); // Awaited below; this only avoids an "unhandled" warning meanwhile.
    }

    try {
        send("meta", {
            chatId: prepared.chat._id,
            isNewChat: createdChat,
            topic: prepared.chat.topic,
            // Time the server spent before this point, to measure the overhead before the AI starts.
            serverMs: req.receivedAt ? Date.now() - req.receivedAt : undefined,
            steps: req.timings
        });

        // Web search, only for messages that need current facts (or when the user asked for it).
        const previous = prepared.oldMessages;
        const decision = decideSearch(prepared.content, {
            force: prepared.forceSearch,
            previousUsers: previous.filter((m) => m.role === "user"),
            previousAssistant: previous.findLast?.((m) => m.role === "assistant")
        });
        let sources = [];
        let webContext = "";
        // Weather questions get live data from a weather service instead of a web search (which would
        // return articles about weather). A follow-up like "and tomorrow?" uses the earlier question.
        const weatherQuestion = isWeatherQuestion(prepared.content)
            ? prepared.content
            : decision.search && isWeatherQuestion(decision.query) ? decision.query : null;
        if (weatherQuestion) {
            send("status", { stage: "weather" });
            const weather = await lookUpWeather({ question: weatherQuestion, signal: stop.signal });
            if (stop.signal.aborted) return;
            sources = weather.sources;
            if (sources.length) send("sources", { sources });
            webContext = weather.context;
        } else if (decision.search) {
            send("status", { stage: "searching" });
            const { results, reason } = await runWebSearch({ query: decision.query, userId: req.user._id, signal: stop.signal });
            if (stop.signal.aborted) return; // Stopped while searching: nothing written, nothing kept.
            sources = publicSources(results);
            if (sources.length) send("sources", { sources });
            webContext = buildWebContext(results, { searched: reason !== "not-configured" || prepared.forceSearch });
        }

        let result;
        try {
            result = await streamWithFallback({
                model: prepared.modelToUse,
                messages: buildPrompt(req, prepared, webContext),
                signal: stop.signal,
                onDelta: (piece) => send("delta", { t: piece })
            });
        } catch (error) {
            logAiFailure(error);
            // "tried" lists each provider and how it failed (for example "gemini:400"), to diagnose
            // problems on the live server. Names and status codes only.
            send("error", { ...describeAiError(error), tried: error?.attempts });
            return;
        }

        if (result.stopped && !result.aiReply.trim()) {
            return; // Stopped before the first word: nothing to keep.
        }

        try {
            await chatReady;
            saved = await saveExchange(req, prepared, result, sources);
        } catch (error) {
            console.error("Saving the streamed reply failed:", error);
            reportError(error, "save-reply");
            send("error", { status: 500, message: "Your reply could not be saved. Please try again." });
            return;
        }

        send("done", { ...replyPayload(req, prepared, saved, result), stopped: result.stopped });
        summarizeLater(prepared.chat._id);
    } catch (error) {
        // For example the new chat could not be created. The stream is already open, so the
        // failure is reported as an event.
        console.error("Streamed reply failed:", error);
        reportError(error, "stream-reply");
        send("error", { status: 500, message: "Something went wrong on the server. Please try again." });
    } finally {
        // The save must have finished (or failed) before it can be undone.
        await chatReady.catch(() => {});
        if (createdChat && !saved) {
            // Only while it is still empty: never remove a chat that has messages.
            await Chat.deleteOne({ _id: prepared.chat._id, userId: req.user._id, messageCount: 0 }).catch((error) =>
                console.error("Removing the empty new chat failed:", error)
            );
        }
        if (chatLockToken) await releaseLock(chatLockKey, chatLockToken);
        finish();
    }
};

const handleSendMessage = async (req,res, preparing) =>{
    try{
        const prepared = await preparing;
        if (prepared.fail) {
            return res.status(prepared.fail.status).json({ message: prepared.fail.message });
        }

        if (wantsStream(req)) {
            await sendStreamedReply(req, res, prepared);
        } else {
            await sendJsonReply(req, res, prepared);
        }
    }catch(err){
        console.log(err);
        reportError(err, "send-message");

        if (!res.headersSent) {
            res.status(500).json({
                message: "Internal server error"
            })
        } else if (!res.writableEnded) {
            res.end();
        }
    }
}

// Only one reply per chat (or one new chat per user) is generated at a time. A second request
// from another tab or a double click would otherwise interleave messages and summaries.
export const sendMessage = async (req,res) =>{
    const { chatId } = req.params;
    let lockKey = null;

    if (!chatId) {
        lockKey = `chat-lock:new:${req.user._id}`;
    } else if (mongoose.Types.ObjectId.isValid(chatId)) {
        lockKey = `chat-lock:${chatId}`;
    }

    let lockToken = null;

    // Loading the chat (read-only) starts at the same time as taking the lock: one wait instead of two.
    // Its result is only used once the lock is held.
    const timings = (req.timings ||= {});
    const prepareStarted = Date.now();
    const preparing = prepareSend(req);
    preparing.then(() => { timings.load = Date.now() - prepareStarted; }, () => {});
    preparing.catch(() => {}); // Awaited in handleSendMessage; avoids an "unhandled" warning if the lock is refused.

    if (lockKey) {
        const lockStarted = Date.now();
        lockToken = await acquireLock(lockKey, SEND_LOCK_SECONDS);
        timings.lock = Date.now() - lockStarted;

        if (!lockToken) {
            return res.status(409).json({
                message: "Sova is still replying to your previous message. Please wait a moment."
            });
        }
    }

    try {
        await handleSendMessage(req,res, preparing);
    } finally {
        if (lockKey) {
            await releaseLock(lockKey, lockToken);
        }
    }
}
