import { ApiError, apiRequest, postEventStream, type StreamEvent } from './client';
import { DEFAULT_MODEL } from './config';
import { generateId } from '@/lib/id';

export interface RawMessage {
  _id?: string;
  id?: string;
  role?: string;
  sender?: string;
  content?: string;
  text?: string;
  response?: string;
  createdAt?: string;
  timestamp?: string;
  [key: string]: unknown;
}

export interface NormalizedMessage {
  id: string;
  /** The id the server saved it under. Messages shown before the server answered keep a local `id`. */
  serverId?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt?: string;
  /** The reply is still being written (shown with a caret, no action buttons yet). */
  streaming?: boolean;
  /** The user pressed Stop; the reply holds what was written until then. */
  stopped?: boolean;
  /** Web pages the reply is based on. */
  sources?: MessageSource[];
  /** While waiting for the first words: Sova is searching the web, or checking the weather. */
  searching?: SearchStage;
  /** Files attached to a user's message. */
  attachments?: MessageAttachment[];
}

export interface MessageAttachment {
  kind: 'image' | 'document';
  name: string;
  /** A small preview of an image, only in the session that sent it (images are not stored). */
  previewUrl?: string;
}

/** A file as it is sent with a message (see lib/attachments). */
export interface OutgoingAttachment {
  kind: 'image' | 'document';
  name: string;
  dataUrl?: string;
  text?: string;
}

function readAttachmentList(value: unknown): MessageAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list: MessageAttachment[] = [];
  for (const item of value.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue;
    const { kind, name } = item as Record<string, unknown>;
    if ((kind === 'image' || kind === 'document') && typeof name === 'string' && name.trim()) {
      list.push({ kind, name: name.trim().slice(0, 120) });
    }
  }
  return list.length ? list : undefined;
}

export type SearchStage = 'web' | 'weather';

export interface MessageSource {
  title: string;
  url: string;
}

// Only well-formed https links are ever shown (the server sends nothing else, but data is checked
// where it is used).
function readSources(value: unknown): MessageSource[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const sources: MessageSource[] = [];
  for (const item of value.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue;
    const { title, url } = item as Record<string, unknown>;
    if (typeof url !== 'string') continue;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') continue;
      sources.push({ title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 160) : parsed.hostname, url: parsed.toString() });
    } catch {
      // Not a valid link: left out.
    }
  }
  return sources.length ? sources : undefined;
}

function normalizeRole(
  raw: RawMessage,
): 'user' | 'assistant' | 'system' {
  const role = (
    raw.role ||
    raw.sender ||
    ''
  ).toLowerCase();

  if (role === 'user' || role === 'human') {
    return 'user';
  }

  if (
    role === 'assistant' ||
    role === 'ai' ||
    role === 'bot' ||
    role === 'model'
  ) {
    return 'assistant';
  }

  if (role === 'system') {
    return 'system';
  }

  if (raw.response && !raw.content) {
    return 'assistant';
  }

  return 'user';
}

function normalizeContent(raw: RawMessage): string {
  if (raw.content) {
    return String(raw.content);
  }

  if (raw.text) {
    return String(raw.text);
  }

  if (raw.response) {
    return String(raw.response);
  }

  return '';
}

function normalizeMessage(
  raw: RawMessage,
): NormalizedMessage {
  const role = normalizeRole(raw);
  const content = normalizeContent(raw);

  return {
    id: String(
      raw._id ||
      raw.id ||
      generateId(),
    ),
    serverId: raw._id ? String(raw._id) : undefined,
    role,
    content,
    createdAt:
      raw.createdAt ||
      raw.timestamp,
    sources: readSources(raw.sources),
    attachments: readAttachmentList(raw.attachments),
  };
}

function normalizeAssistantMessage(raw: RawMessage): NormalizedMessage {
  const message = normalizeMessage(raw);
  if (!message.content.trim()) {
    throw new Error('The assistant returned no usable reply. Please try again.');
  }
  return message;
}

function extractMessageArray(
  data: unknown,
): RawMessage[] {
  if (!data) {
    return [];
  }

  if (Array.isArray(data)) {
    return data as RawMessage[];
  }

  if (typeof data === 'object') {
    const obj = data as Record<string, unknown>;

    // Backend getMessage returns:
    // {
    //   message: "...",
    //   msg: [...]
    // }

    if (Array.isArray(obj.msg)) {
      return obj.msg as RawMessage[];
    }

    if (Array.isArray(obj.messages)) {
      return obj.messages as RawMessage[];
    }

    if (Array.isArray(obj.data)) {
      return obj.data as RawMessage[];
    }

    if (Array.isArray(obj.result)) {
      return obj.result as RawMessage[];
    }
  }

  return [];
}

export function getMessages(chatId: string) {
  return apiRequest<unknown>(
    `/api/message/${chatId}`,
  ).then((data) =>
    extractMessageArray(data).map(
      normalizeMessage,
    ).filter(
      (message) =>
        message.role !== 'assistant' || message.content.trim().length > 0,
    ),
  );
}

// A sleeping free-tier server can need up to a minute before it answers at all.
const STREAM_CONNECT_TIMEOUT_MS = 100_000;
// The server sends a keep-alive every 15 s, so a minute of silence means the connection is gone.
const STREAM_IDLE_TIMEOUT_MS = 60_000;
// Right after Stop, the server spends a moment saving the partial reply and the chat is still
// locked. A message sent in that moment waits briefly and tries again instead of failing.
const LOCKED_RETRIES = 3;
const LOCKED_RETRY_DELAY_MS = 700;

export interface StreamReplyOptions {
  /** The open chat, or null to start a new one. */
  chatId: string | null;
  content: string;
  model?: string;
  /** The user switched on "Search the web" for this message. */
  webSearch?: boolean;
  /** Regenerate or edit: the saved id of the latest user message, which this exchange replaces. */
  replace?: string;
  /** Images and documents attached to the message. */
  attachments?: OutgoingAttachment[];
  signal: AbortSignal;
  /** The chat the reply belongs to, as soon as the server has it (a new chat is saved right away). */
  onChatId?: (info: { chatId: string; isNewChat: boolean; topic?: string }) => void;
  /** Each new piece of the reply text. */
  onDelta: (text: string) => void;
  /** Sova started looking something up for this message (a web search or the weather). */
  onSearching?: (stage: SearchStage) => void;
  /** The web pages the reply will be based on. */
  onSources?: (sources: MessageSource[]) => void;
}

export type StreamReplyResult =
  | {
      stopped: false;
      chatId: string;
      topic?: string;
      userMessage: NormalizedMessage;
      assistantMessage: NormalizedMessage;
    }
  /** Stop was pressed. The server keeps whatever text was already written. */
  | { stopped: true };

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

// The finished reply, from the stream's "done" event or from an older server's JSON answer.
function readFinishedReply(data: unknown, content: string): Exclude<StreamReplyResult, { stopped: true }> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('The server returned an invalid reply.');
  }
  const obj = data as Record<string, unknown>;
  const chatId = String(obj.chatId || '');
  if (!chatId) throw new Error('The server did not create a conversation.');

  const userMessage =
    obj.userMessage && typeof obj.userMessage === 'object'
      ? normalizeMessage(obj.userMessage as RawMessage)
      : { id: generateId(), role: 'user' as const, content };

  let assistantMessage: NormalizedMessage | null = null;
  if (obj.assistantMessage && typeof obj.assistantMessage === 'object') {
    assistantMessage = normalizeAssistantMessage(obj.assistantMessage as RawMessage);
  } else if (obj.reply) {
    assistantMessage = normalizeAssistantMessage({ id: generateId(), role: 'assistant', content: String(obj.reply) });
  }
  if (!assistantMessage) throw new Error('The server returned no assistant reply.');

  return {
    stopped: false,
    chatId,
    topic: typeof obj.topic === 'string' ? obj.topic : undefined,
    userMessage,
    assistantMessage,
  };
}

/**
 * Sends a message and streams the reply. Resolves when the reply is complete and saved, or with
 * { stopped: true } when `signal` is aborted (the Stop button). Failures throw an ApiError with
 * a message that can be shown to the user; nothing is saved for a failed reply.
 */
export async function streamReply(options: StreamReplyOptions): Promise<StreamReplyResult> {
  const { chatId, content, model = DEFAULT_MODEL, webSearch = false, replace, attachments, signal, onChatId, onDelta, onSearching, onSources } = options;
  const path = chatId ? `/api/message/${chatId}` : '/api/message/';
  // The time zone lets Sova tell the model today's date and time where the user is.
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const extra = {
    webSearch,
    timeZone,
    ...(replace ? { replace } : {}),
    ...(attachments?.length ? { attachments } : {}),
  };
  const body = chatId ? { content, ...extra } : { content, model, ...extra };

  for (let attempt = 0; ; attempt += 1) {
    // Filled in by the events below.
    const outcome: { finished: Exclude<StreamReplyResult, { stopped: true }> | null; failure: ApiError | null } = {
      finished: null,
      failure: null,
    };

    const onEvent = ({ event, data }: StreamEvent) => {
      const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
      if (event === 'meta' && typeof obj.chatId === 'string') {
        onChatId?.({
          chatId: obj.chatId,
          isNewChat: obj.isNewChat === true,
          topic: typeof obj.topic === 'string' ? obj.topic : undefined,
        });
      } else if (event === 'delta' && typeof obj.t === 'string') {
        onDelta(obj.t);
      } else if (event === 'status' && (obj.stage === 'searching' || obj.stage === 'weather')) {
        onSearching?.(obj.stage === 'weather' ? 'weather' : 'web');
      } else if (event === 'sources') {
        const sources = readSources(obj.sources);
        if (sources) onSources?.(sources);
      } else if (event === 'done') {
        outcome.finished = readFinishedReply(data, content);
      } else if (event === 'error') {
        const status = typeof obj.status === 'number' ? obj.status : 502;
        const message = typeof obj.message === 'string' ? obj.message : 'Unable to generate a reply. Please try again.';
        outcome.failure = new ApiError(message, status, data);
      }
    };

    try {
      const { json } = await postEventStream(path, {
        body,
        signal,
        connectTimeoutMs: STREAM_CONNECT_TIMEOUT_MS,
        idleTimeoutMs: STREAM_IDLE_TIMEOUT_MS,
        onEvent,
      });

      if (json !== undefined) {
        // An older server answered with the whole reply at once.
        const reply = readFinishedReply(json, content);
        onChatId?.({ chatId: reply.chatId, isNewChat: !chatId, topic: reply.topic });
        onDelta(reply.assistantMessage.content);
        return reply;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return { stopped: true };
      const isLocked = err instanceof ApiError && err.status === 409;
      if (isLocked && attempt < LOCKED_RETRIES && !signal.aborted) {
        await wait(LOCKED_RETRY_DELAY_MS);
        if (signal.aborted) return { stopped: true };
        continue;
      }
      throw err;
    }

    if (outcome.failure) throw outcome.failure;
    if (outcome.finished) return outcome.finished;
    if (signal.aborted) return { stopped: true };
    // The stream ended without "done" or "error": the connection broke halfway.
    throw new ApiError('The connection was interrupted. Please try again.', 0);
  }
}