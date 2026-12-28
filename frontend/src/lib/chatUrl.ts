// The open chat lives in the address bar (/c/<chat id>), like other chat apps. A refresh reopens
// the same chat, a link opens it directly, and the browser's Back and Forward buttons move between
// chats. "/" is a new chat.

const CHAT_PATH = /^\/c\/([a-f\d]{24})\/?$/i;

/** The chat id in the current address, or null on the new-chat page. */
export function chatIdFromUrl(): string | null {
  return CHAT_PATH.exec(window.location.pathname)?.[1] ?? null;
}

const pathFor = (chatId: string | null) => (chatId ? `/c/${chatId}` : '/');

/**
 * Shows `chatId` in the address bar. `replace` swaps the current history entry (used when the
 * page itself changes chat, for example a new chat getting its id) instead of adding one.
 */
export function showChatInUrl(chatId: string | null, { replace = false } = {}) {
  const path = pathFor(chatId);
  if (window.location.pathname === path) return;
  if (replace) window.history.replaceState(null, '', path);
  else window.history.pushState(null, '', path);
}
