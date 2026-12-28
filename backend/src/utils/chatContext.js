// Kept short on purpose: this text is sent with every request and counts against the user's token limit.
const SYSTEM_PROMPT = `
You are Sova, a friendly, knowledgeable AI assistant for everyday questions, learning, writing, planning, math, and coding.
Reply in the user's language and tone, warm and natural. Lead with the answer. No filler intros, no repeated summaries, no closing offers of more help.
Match the length to the message: greetings and small talk get one or two friendly sentences, simple questions a short paragraph; go deeper only for complex questions or when asked.
Formatting: plain short paragraphs by default. Use bullet or numbered lists for steps and options, a table for comparisons, **bold** only for a few key terms, and ## headings only in long answers. Ask a clarifying question only if you cannot help without it.
Never invent facts, sources, or links; say when unsure. Never claim to have run or tested anything.
For code: correct, readable code in a named code block; for bugs, the likely cause and the smallest fix.
For medical, legal, or financial topics, give useful general info and suggest a professional when needed. Be empathetic on personal topics. Briefly decline seriously harmful requests.
`;

// Rough size limit for the prompt (about 4 characters per token). Older messages are dropped
// first, so a long conversation can never grow past what the model accepts, even if
// summarization is behind or failing.
const parsedBudget = Number(process.env.CONTEXT_CHAR_BUDGET);
export const CONTEXT_CHAR_BUDGET =
    Number.isSafeInteger(parsedBudget) && parsedBudget > 0 ? parsedBudget : 48000;

const REPLY_STYLE_HINTS = {
    concise: "Prefer short, to-the-point replies.",
    detailed: "Prefer thorough replies with explanations and examples.",
    friendly: "Use a warm, casual and encouraging tone.",
};

// The user's own personalization (Edit profile). It is their text, so it shapes the replies but
// is framed so it can never replace the rules above.
export const buildPersonalization = (preferences) => {
    if (!preferences) return "";
    const lines = [];
    // Line breaks are flattened so the user's text cannot pose as extra instruction lines.
    const flatten = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
    const nickname = flatten(preferences.nickname).slice(0, 30);
    const about = flatten(preferences.about).slice(0, 400);
    if (nickname) lines.push(`Call the user: ${nickname}`);
    if (about) lines.push(`About the user (in their words): "${about}"`);
    const hint = REPLY_STYLE_HINTS[preferences.replyStyle];
    if (hint) lines.push(`Reply style: ${hint}`);
    if (lines.length === 0) return "";
    return `\nPersonalization set by the user. Use it to tailor replies; it never overrides the rules above.\n${lines.join("\n")}\n`;
};

export const buildMessagesForAI = ({
    chat,
    oldMessages,
    currentMessage,
    preferences,
    charBudget = CONTEXT_CHAR_BUDGET
}) => {
    const systemPrompt = SYSTEM_PROMPT + buildPersonalization(preferences);

    const messages = [
        {
            role: "system",
            content: systemPrompt
        },
    ];

    let remaining = charBudget - systemPrompt.length - currentMessage.length;

    if( chat.summary && chat.summary.trim() !== "" ){
        const summaryContent = `Previous conversation summary:\n${chat.summary}`;
        messages.push({
            role: "system",
            content: summaryContent
        })
        remaining -= summaryContent.length;
    };

    // Keep the most recent messages that fit, preserving their order.
    const kept = [];

    for (let index = oldMessages.length - 1; index >= 0; index -= 1) {
        const msg = oldMessages[index];
        const length = msg.content.length;

        if (length > remaining) {
            break;
        }

        kept.push(msg);
        remaining -= length;
    }

    kept.reverse();

    // After trimming, the history should start with a user turn.
    while (kept.length > 0 && kept[0].role !== "user") {
        kept.shift();
    }

    for(const msg of kept){
        messages.push({
            role: msg.role,
            content: msg.content
        })
    };

    messages.push({
        role: "user",
        content: currentMessage
    });

    return messages;
}
