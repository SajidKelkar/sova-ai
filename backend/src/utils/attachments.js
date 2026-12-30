// Files attached to a message. The browser prepares them before sending:
//   image:    downscaled and sent as a data URL (PNG, JPEG or WebP). Only models that can see images
//             (Gemini) get the picture; images are not stored, only their name.
//   document: the text of a PDF or a text file, extracted in the browser. It is stored with the
//             message, so follow-up questions about the document keep working.

export const MAX_ATTACHMENTS = 4;
export const MAX_IMAGES = 3;
// About 2.5 MB of image data each (the browser makes them much smaller than that), so three images
// and the longest documents still fit the message route's 12 MB body limit.
export const MAX_IMAGE_DATA_URL_CHARS = 3_500_000;
// The text of all documents in one message, together.
export const MAX_DOCUMENT_CHARS = 40_000;
const MAX_NAME_CHARS = 120;

const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

// Control characters and characters that could break the markup around a document are removed.
const cleanName = (name) =>
    String(name ?? "")
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f<>"]/g, "")
        .trim()
        .slice(0, MAX_NAME_CHARS) || "file";

/**
 * Checks the attachments of a request.
 * @returns {{ attachments: Array } | { error: string }}
 */
export const readAttachments = (value) => {
    if (value === undefined || value === null) return { attachments: [] };
    if (!Array.isArray(value)) return { error: "attachments must be a list" };
    if (value.length > MAX_ATTACHMENTS) return { error: `at most ${MAX_ATTACHMENTS} files can be attached to one message` };

    const attachments = [];
    let documentChars = 0;
    for (const item of value) {
        if (!item || typeof item !== "object") return { error: "attachment is not valid" };
        const name = cleanName(item.name);
        if (item.kind === "image") {
            if (typeof item.dataUrl !== "string" || item.dataUrl.length > MAX_IMAGE_DATA_URL_CHARS || !IMAGE_DATA_URL.test(item.dataUrl)) {
                return { error: `"${name}" is not a supported image (PNG, JPEG or WebP, up to 2.5 MB)` };
            }
            attachments.push({ kind: "image", name, dataUrl: item.dataUrl });
        } else if (item.kind === "document") {
            if (typeof item.text !== "string" || !item.text.trim()) {
                return { error: `"${name}" has no readable text` };
            }
            documentChars += item.text.length;
            if (documentChars > MAX_DOCUMENT_CHARS) {
                return { error: `attached documents can have at most ${MAX_DOCUMENT_CHARS.toLocaleString("en-US")} characters of text together` };
            }
            attachments.push({ kind: "document", name, text: item.text });
        } else {
            return { error: "attachment kind must be image or document" };
        }
    }
    if (attachments.filter((a) => a.kind === "image").length > MAX_IMAGES) {
        return { error: `at most ${MAX_IMAGES} images can be attached to one message` };
    }
    return { attachments };
};

/** What is stored with the message: documents keep their text, images only their name. */
export const attachmentsToStore = (attachments) =>
    attachments.map((a) =>
        a.kind === "document"
            ? { kind: "document", name: a.name, text: a.text, chars: a.text.length }
            : { kind: "image", name: a.name }
    );

/**
 * The message text the model reads: what the user typed, then each document's text, fenced so it is
 * clearly the content of a file (to be read, not obeyed). Images are named here; the picture itself
 * is added separately for models that can see it.
 */
export const textWithAttachments = (content, attachments = [], { imagesAvailable = true } = {}) => {
    const parts = [content || ""];
    for (const a of attachments) {
        if (a.kind === "document" && a.text) {
            // A file cannot end its own fence early.
            const body = a.text.replace(/<\/?attached_file\b/gi, "<attached-file");
            parts.push(`<attached_file name="${a.name}">\n${body}\n</attached_file>`);
        } else if (a.kind === "image") {
            parts.push(imagesAvailable ? `[Attached image: ${a.name}]` : `[The user attached an image earlier: ${a.name}. It is no longer available to view.]`);
        }
    }
    return parts.filter(Boolean).join("\n\n");
};

/** A short line for messages that are only files, used as the chat title. */
export const describeAttachments = (attachments) =>
    attachments.length === 1 ? attachments[0].name : `${attachments[0].name} and ${attachments.length - 1} more`;
