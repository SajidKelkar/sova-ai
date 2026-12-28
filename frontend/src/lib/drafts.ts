// Unsent text in the message box, saved per chat for this browser tab (sessionStorage), so it
// survives a page refresh but never shows up in another chat.

const DRAFT_PREFIX = 'sova-draft:';
/** The draft of a chat that has not been sent yet ("New chat"). */
export const NEW_CHAT_DRAFT = 'new';

const storageKey = (chatKey: string) => `${DRAFT_PREFIX}${chatKey}`;

export function readDraft(chatKey: string): string {
  try {
    return sessionStorage.getItem(storageKey(chatKey)) ?? '';
  } catch {
    return '';
  }
}

export function writeDraft(chatKey: string, text: string) {
  try {
    if (text) sessionStorage.setItem(storageKey(chatKey), text);
    else sessionStorage.removeItem(storageKey(chatKey));
  } catch {
    // Storage can be unavailable (private mode). Drafts are a nicety, not a requirement.
  }
}

/**
 * A new chat gets its id once the first reply is saved. Whatever the user typed meanwhile moves
 * from the "new chat" draft to that chat's own draft.
 */
export function moveDraft(fromKey: string, toKey: string) {
  const text = readDraft(fromKey);
  writeDraft(fromKey, '');
  if (text) writeDraft(toKey, text);
}

/** Removes every draft (on sign-out, so the next person on this tab never sees them). */
export function clearDrafts() {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(DRAFT_PREFIX)) sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore.
  }
}

// Drafts from the old single-draft version would otherwise appear in whichever chat opens first.
try {
  sessionStorage.removeItem('sova-draft');
} catch {
  // Ignore.
}
