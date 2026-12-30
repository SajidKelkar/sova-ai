// Regenerate and edit replace the latest exchange of a chat: the user's last message and the reply
// to it. Only the latest one can be replaced, so no later messages are ever lost, and the history
// the model sees stays consistent.

/**
 * @param {Array<{_id: unknown, role: string}>} newestFirst the chat's messages, newest first
 * @param {string} userMessageId the user message to replace (must be the latest user message)
 * @returns {string[] | null} ids of the messages to remove, or null when it cannot be replaced
 */
export const planReplacement = (newestFirst, userMessageId) => {
    if (typeof userMessageId !== "string" || !Array.isArray(newestFirst)) return null;
    const [first, second] = newestFirst;
    if (!first) return null;
    // The latest exchange: the user's message and its reply.
    if (first.role === "assistant" && second?.role === "user" && String(second._id) === userMessageId) {
        return [String(second._id), String(first._id)];
    }
    // A user message without a reply (should not happen, as both are saved together).
    if (first.role === "user" && String(first._id) === userMessageId) {
        return [String(first._id)];
    }
    return null;
};
