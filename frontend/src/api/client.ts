import { API_BASE_URL } from './config';

export class ApiError extends Error {
  status: number;
  body: unknown;

  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

function getErrorMessage(status: number): string {
  switch (status) {
    case 400:
      return 'The request was invalid. Please check your input and try again.';
    case 401:
      return 'Your session has expired. Please log in again.';
    case 403:
      return 'You do not have permission to perform this action.';
    case 404:
      return 'The requested resource was not found.';
    case 409:
      return 'This action conflicts with another request in progress. Please try again.';
    case 413:
      return 'Your message is too long.';
    case 429:
      return 'Too many requests. Please try again in a moment.';
    case 500:
    case 502:
    case 503:
      return 'Something went wrong on the server. Please try again.';
    case 504:
      return 'The server took too long to respond. Please try again.';
    default:
      return 'Something went wrong. Please try again.';
  }
}

const DEFAULT_TIMEOUT_MS = 30_000;

interface RequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Give up after this many milliseconds. AI replies need much longer than normal calls. */
  timeoutMs?: number;
}

export async function apiRequest<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    method = 'GET',
    body,
    signal,
    headers: extraHeaders,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = options;

  const headers: Record<string, string> = {
    ...extraHeaders,
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  // Without a timeout a stalled connection leaves the UI waiting forever.
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const forwardAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener('abort', forwardAbort, { once: true });
    }
  }

  let response: Response;
  let text: string;

  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers,
      credentials: 'include',
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    text = await response.text();
  } catch (err) {
    if (timedOut) {
      throw new ApiError('The server took too long to respond. Please try again.', 0);
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiError('Unable to connect to the server. Please try again.', 0);
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }

  const parsed = parseBody(text);

  if (!response.ok) {
    throw toApiError(response.status, parsed);
  }

  return parsed as T;
}

function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// The server's own message when it sent one (for example "Token limit reached"), otherwise a
// generic message for the status code.
function toApiError(status: number, parsed: unknown): ApiError {
  let message = getErrorMessage(status);
  if (parsed && typeof parsed === 'object' && 'message' in parsed) {
    const msgVal = (parsed as Record<string, unknown>).message;
    if (typeof msgVal === 'string') message = msgVal;
  }
  return new ApiError(message, status, parsed);
}

// ---- Server-Sent Events (streamed AI replies) ----

export interface StreamEvent {
  event: string;
  data: unknown;
}

interface StreamOptions {
  body: unknown;
  signal: AbortSignal;
  /** How long to wait for the server to answer at all (a sleeping server needs up to a minute). */
  connectTimeoutMs: number;
  /** How long the stream may stay silent. The server sends a keep-alive every 15 seconds. */
  idleTimeoutMs: number;
  /** Called for every event, in order. */
  onEvent: (event: StreamEvent) => void;
}

/**
 * POSTs `body` and reads the reply as a stream of events. If the server answers with plain JSON
 * instead (an older server version), that JSON is returned and no events are delivered.
 * Errors before the stream starts are thrown as ApiError, exactly like apiRequest.
 * When `signal` is aborted, the promise rejects with an AbortError (DOMException).
 */
export async function postEventStream(path: string, options: StreamOptions): Promise<{ json?: unknown }> {
  const { body, signal, connectTimeoutMs, idleTimeoutMs, onEvent } = options;
  const controller = new AbortController();
  let timedOut = false;
  let timer = 0;
  const arm = (ms: number) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, ms);
  };
  const forwardAbort = () => controller.abort();
  if (signal.aborted) controller.abort();
  else signal.addEventListener('abort', forwardAbort, { once: true });

  const rethrow = (err: unknown): never => {
    if (timedOut) throw new ApiError('The server took too long to respond. Please try again.', 0);
    if (signal.aborted) throw new DOMException('The request was stopped.', 'AbortError');
    if (err instanceof ApiError) throw err;
    throw new ApiError('Unable to connect to the server. Please try again.', 0);
  };

  try {
    arm(connectTimeoutMs);
    let response: Response;
    try {
      response = await fetch(`${API_BASE_URL}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        credentials: 'include',
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      return rethrow(err);
    }

    const contentType = response.headers.get('content-type') || '';
    if (!response.ok || !contentType.includes('text/event-stream') || !response.body) {
      let text = '';
      try {
        text = await response.text();
      } catch (err) {
        return rethrow(err);
      }
      const parsed = parseBody(text);
      if (!response.ok) throw toApiError(response.status, parsed);
      return { json: parsed };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        arm(idleTimeoutMs);
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        // Events are separated by a blank line.
        let boundary = buffer.search(/\r?\n\r?\n/);
        while (boundary !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary).replace(/^\r?\n\r?\n/, '');
          const parsedEvent = parseEventBlock(block);
          if (parsedEvent) onEvent(parsedEvent);
          boundary = buffer.search(/\r?\n\r?\n/);
        }
      }
    } catch (err) {
      reader.cancel().catch(() => {});
      return rethrow(err);
    }
    return {};
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', forwardAbort);
  }
}

// One event: "event: name" and "data: ..." lines. Lines starting with ":" are keep-alives.
function parseEventBlock(block: string): StreamEvent | null {
  let event = 'message';
  const data: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  }
  if (data.length === 0) return null;
  const raw = data.join('\n');
  try {
    return { event, data: JSON.parse(raw) };
  } catch {
    return { event, data: raw };
  }
}

// Only 401 means "you are not signed in (any more)". A 403 is a refusal of one action (for example
// choosing a different Google account when confirming it is you) and must not sign the user out.
export function isAuthError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}
