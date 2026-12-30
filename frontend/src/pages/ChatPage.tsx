import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Menu, Moon, PanelLeftClose, PanelLeft, PenSquare, Sun, X } from 'lucide-react';
import { Sidebar } from '@/components/Sidebar';
import { MessageList } from '@/components/MessageList';
import { MessageInput, type ComposerSeed } from '@/components/MessageInput';
import type { PreparedAttachment } from '@/lib/attachments';
import { ChatMenu } from '@/components/ChatMenu';
import { useTheme } from '@/context/ThemeContext';
import { useToast } from '@/context/ToastContext';
import {
  conversationToMarkdown,
  conversationToPlainText,
  downloadTextFile,
  makeFilename,
} from '@/lib/exportChat';
import { EmptyState } from '@/components/EmptyState';
import { BrandMark } from '@/components/BrandMark';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { CommandPalette } from '@/components/CommandPalette';
import { LoginDialog } from '@/components/LoginDialog';
import { SignupDialog } from '@/components/SignupDialog';
import { SettingsDialog } from '@/components/SettingsDialog';
import { clearUpdateReloadFlag, prefetchLazyParts } from '@/lib/lazyParts';
import { forgetGoogleSession, preloadGoogleSignIn } from '@/lib/googleIdentity';
import { afterFirstPaint } from '@/lib/afterFirstPaint';
import { useAuth } from '@/context/AuthContext';
import {
  getRecentChats,
  deleteAllChats as apiDeleteAllChats,
  deleteChat as apiDeleteChat,
  type NormalizedChat,
} from '@/api/chat';
import {
  getMessages,
  streamReply,
  type NormalizedMessage,
} from '@/api/message';
import { logout as apiLogout, deleteAccount as apiDeleteAccount } from '@/api/auth';
import { ApiError, isAuthError } from '@/api/client';
import { generateId } from '@/lib/id';
import { createSmoothText } from '@/lib/smoothText';
import { enableLiteEffects, prefersLiteEffects, watchFrameRate } from '@/lib/effectsQuality';
import { DEFAULT_MODEL } from '@/api/config';
import { clearDrafts, moveDraft, NEW_CHAT_DRAFT, writeDraft } from '@/lib/drafts';
import { chatIdFromUrl, showChatInUrl } from '@/lib/chatUrl';
import { formatDuration, getFirstName } from '@/lib/format';

const APP_TITLE = 'Sova AI: Chat Assistant';
// Fixed positions and timings for the drifting dust in the chat area (the same on every render).
const DUST = Array.from({ length: 18 }, (_, index) => ({
  left: (index * 37 + 11) % 97,
  size: 1.5 + ((index * 13) % 3),
  duration: 16 + ((index * 7) % 14),
  delay: (index * 5) % 22,
  drift: ((index % 2 === 0 ? 1 : -1) * (14 + ((index * 11) % 36))),
}));


// Turns a failed send into a message a person can act on.
function describeSendError(err: unknown): string {
  if (err instanceof ApiError) {
    // The usage-limit response says how long until the limit resets.
    if (err.status === 429 && err.body && typeof err.body === 'object') {
      const retryAfter = (err.body as { retryAfter?: unknown }).retryAfter;
      if (typeof retryAfter === 'number' && retryAfter > 0) {
        return `You've reached your usage limit for now. It resets in about ${formatDuration(retryAfter * 1000)}.`;
      }
    }
    return err.message;
  }

  return err instanceof Error
    ? err.message
    : 'Something went wrong while sending your message.';
}

type AuthModal = 'login' | 'signup' | null;

// A reply that is being written.
interface LiveReply {
  controller: AbortController;
  /** The chat it belongs to, once the server has it. */
  chatId: string | null;
  /** The screen (view revision) that shows it. Changes when its chat is opened again. */
  ownerView: number;
  userMsg: NormalizedMessage;
  /** The reply as far as it has been shown. */
  reply: NormalizedMessage;
  /** The server has saved it, so the chat's stored messages include it. */
  saved: boolean;
  /** Regenerate or edit: the saved id of the user message this exchange replaces. */
  replaces?: string;
}

// The saved id of a message, if the server has it.
const savedIdOf = (message: NormalizedMessage) => message.serverId;

// The live reply of a chat that the server has not saved yet, if any.
function findLiveReply(liveReplies: Map<string, LiveReply>, chatId: string) {
  return Array.from(liveReplies.values()).find((live) => live.chatId === chatId && !live.saved);
}

export function ChatPage() {
  const { status, isAuthenticated, logoutFrontend, authError, user, refreshUser, setUser } = useAuth();
  const checkingSession = status === 'checking';
  const { theme, toggleTheme } = useTheme();
  const { showToast } = useToast();
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [chats, setChats] = useState<NormalizedChat[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<NormalizedMessage[]>([]);
  const [loadingChats, setLoadingChats] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  // Replies being written. A reply keeps going when another chat is opened, and opening its chat
  // again shows it live. Only the screen that shows a reply is "busy" (Stop button).
  const liveReplies = useRef(new Map<string, LiveReply>());
  const [streamingViews, setStreamingViews] = useState<readonly number[]>([]);
  // Messages of chats opened (or prefetched) in this visit, so going back to one is instant.
  // Kept in memory only, and cleared on sign-out.
  const messageCache = useRef(new Map<string, NormalizedMessage[]>());
  const messageRequests = useRef(new Map<string, Promise<NormalizedMessage[]>>());
  const syncLiveReplies = useCallback(() => {
    setStreamingViews(Array.from(liveReplies.current.values(), (live) => live.ownerView));
  }, []);

  // Mirrors activeViewRevision (below) so the page re-renders when the view changes.
  const [viewRevision, setViewRevision] = useState(0);
  const isSending = streamingViews.includes(viewRevision);
  const isAnyReplyStreaming = streamingViews.length > 0;
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showDeleteAllChats, setShowDeleteAllChats] = useState(false);
  const [deletingAllChats, setDeletingAllChats] = useState(false);
  // Guests see only the chat. The sidebar appears once the user is logged in.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [composerSeed, setComposerSeed] = useState<ComposerSeed | undefined>(undefined);
  const composerSeedCounter = useRef(0);

  // Puts text into the message box. Each call gets a new id, so the same text can be set again.
  const seedComposer = useCallback((text: string, attachments?: PreparedAttachment[]) => {
    composerSeedCounter.current += 1;
    setComposerSeed({ text, attachments, id: composerSeedCounter.current });
  }, []);
  const [authModal, setAuthModal] = useState<AuthModal>(null);
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);
  // Set when login or signup finished successfully, so closing the dialog keeps the pending message.
  const authSucceeded = useRef(false);

  // Confirm dialogs
  const [deleteChatId, setDeleteChatId] = useState<string | null>(null);
  const [deletingChat, setDeletingChat] = useState(false);
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);

  const activeChatRef = useRef<string | null>(null);
  activeChatRef.current = activeChatId;
  const activeViewRevision = useRef(0);
  const messageLoadRevision = useRef(0);
  const chatsLoadRevision = useRef(0);
  const wasAuthenticated = useRef(isAuthenticated);
  // The chat in the address bar is opened once per sign-in (after a refresh or from a link).
  const openedChatFromUrl = useRef(false);
  useEffect(() => {
    setSidebarCollapsed(!isAuthenticated);
    if (!isAuthenticated) {
      setSidebarOpen(false);
      setSettingsOpen(false);
      setShowDeleteAllChats(false);
    }
  }, [isAuthenticated]);

  const handleAuthError = useCallback(
    (err: unknown) => {
      if (isAuthError(err)) {
        forgetGoogleSession();
        logoutFrontend();
      }
    },
    [logoutFrontend],
  );

  const loadChats = useCallback(
    async (showLoading = true) => {
      // Only the newest request may update the list. A slow, older request (or one that was
      // still running when the user logged out) must not overwrite newer or cleared data.
      const requestRevision = ++chatsLoadRevision.current;

      if (showLoading) {
        setLoadingChats(true);
      }

      try {
        const recent = await getRecentChats();
        if (requestRevision === chatsLoadRevision.current) {
          // A new chat whose first reply is still being written may not be in the server's list yet
          // (it is saved while the reply streams): keep it at the top instead of dropping it.
          setChats((prev) => {
            const listed = new Set(recent.map((chat) => chat.id));
            const stillLive = prev.filter((chat) => !listed.has(chat.id) && findLiveReply(liveReplies.current, chat.id));
            return [...stillLive, ...recent];
          });
        }
        return recent;
      } catch (err) {
        // A failed background refresh after sending a message is not worth an error banner.
        if (!isAuthError(err) && showLoading && requestRevision === chatsLoadRevision.current) {
          setError('Unable to load conversations. Please try again.');
        }
        handleAuthError(err);
        return [];
      } finally {
        if (showLoading) {
          setLoadingChats(false);
        }
      }
    },
    [handleAuthError],
  );

  // Shows a chat's messages, with its live reply (if Sova is still writing one) at the end, where it
  // keeps streaming.
  const showChatMessages = useCallback(
    (chatId: string, msgs: NormalizedMessage[]) => {
      const live = findLiveReply(liveReplies.current, chatId);
      // A replacement (regenerate or edit) is saved once the old exchange is gone from the stored copy.
      const replacedAt = live?.replaces ? msgs.findIndex((message) => savedIdOf(message) === live.replaces) : -1;
      // Saved just now (before the browser heard it was done): the stored copy already has it.
      const alreadySaved = live?.replaces
        ? replacedAt === -1
        : live && msgs.length >= 2 && msgs[msgs.length - 2].role === 'user' && msgs[msgs.length - 2].content === live.userMsg.content;
      if (live && !alreadySaved) {
        live.ownerView = activeViewRevision.current;
        // The old exchange is not shown next to the new one that replaces it.
        const before = replacedAt >= 0 ? msgs.slice(0, replacedAt) : msgs;
        setMessages([...before, live.userMsg, live.reply]);
        syncLiveReplies();
      } else {
        setMessages(msgs);
      }
    },
    [syncLiveReplies],
  );

  // One request per chat at a time, shared by "pointing at it" (prefetch) and opening it.
  const fetchChatMessages = useCallback((chatId: string) => {
    const running = messageRequests.current.get(chatId);
    if (running) return running;
    const request = getMessages(chatId)
      .then((msgs) => {
        // A request that started before the latest reply was saved returns fewer messages than the
        // copy updated meanwhile; the newer copy is kept (messages are never removed from a chat).
        const cached = messageCache.current.get(chatId);
        if (!cached || cached.length <= msgs.length) messageCache.current.set(chatId, msgs);
        return msgs;
      })
      .finally(() => messageRequests.current.delete(chatId));
    messageRequests.current.set(chatId, request);
    return request;
  }, []);

  // On desktop, a chat starts loading when the pointer rests on it, so it opens instantly on click.
  const prefetchChat = useCallback(
    (chatId: string) => {
      if (!isAuthenticated || messageCache.current.has(chatId) || chatId === activeChatRef.current) return;
      fetchChatMessages(chatId).catch(() => {
        // Only a head start: opening the chat will try again and report problems.
      });
    },
    [isAuthenticated, fetchChatMessages],
  );

  const loadMessages = useCallback(
    async (chatId: string) => {
      const requestRevision = ++messageLoadRevision.current;
      setError(null);
      // A chat opened before (or prefetched) shows at once and refreshes quietly in the background.
      const cached = messageCache.current.get(chatId);
      if (cached) showChatMessages(chatId, cached);
      setLoadingMessages(!cached);
      try {
        const msgs = await fetchChatMessages(chatId);
        if (
          requestRevision === messageLoadRevision.current &&
          activeChatRef.current === chatId
        ) {
          // Unchanged since the cached copy: nothing to redraw.
          const same =
            cached &&
            cached.length === msgs.length &&
            // Compared by role and text: messages sent in this tab keep their temporary ids on screen.
            cached.every((message, index) => message.role === msgs[index].role && message.content === msgs[index].content);
          if (!same) showChatMessages(chatId, msgs);
        }
      } catch (err) {
        if (
          requestRevision !== messageLoadRevision.current ||
          activeChatRef.current !== chatId
        ) {
          return;
        }
        if (isAuthError(err)) {
          handleAuthError(err);
          return;
        }
        if (err instanceof ApiError && err.status === 404 && findLiveReply(liveReplies.current, chatId)) {
          // Opened in the moment before the new chat was saved: show its live reply.
          showChatMessages(chatId, []);
          return;
        }
        if (err instanceof ApiError && (err.status === 404 || err.status === 400)) {
          // The chat in the address bar does not exist (deleted, or someone else's): start fresh.
          messageCache.current.delete(chatId);
          activeViewRevision.current += 1;
          setViewRevision(activeViewRevision.current);
          activeChatRef.current = null;
          setActiveChatId(null);
          setMessages([]);
          showChatInUrl(null, { replace: true });
          return;
        }
        // With a cached copy on screen, a failed refresh (for example a short network drop) is not
        // worth an error: the chat stays readable.
        if (!cached) {
          setError('Unable to load messages. Please try again.');
          setMessages([]);
        }
      } finally {
        if (requestRevision === messageLoadRevision.current) {
          setLoadingMessages(false);
        }
      }
    },
    [handleAuthError, showChatMessages, fetchChatMessages],
  );

  // On phones the sidebar is a drawer. Opening a login or signup dialog (or finishing it) must
  // not leave the drawer open on top of the chat.
  useEffect(() => {
    setSidebarOpen(false);
  }, [authModal, settingsOpen, isAuthenticated, paletteOpen]);

  const rootRef = useRef<HTMLDivElement>(null);
  const slideTimer = useRef(0);

  // Guests: download Google's sign-in script in the background once the page is idle, so the
  // "Sign in with Google" button is ready the moment Log in / Sign up is opened.
  useEffect(() => {
    if (status !== 'unauthenticated') return;
    return afterFirstPaint(preloadGoogleSignIn, 600);
  }, [status]);

  // The background effects (glows, light beams, grain, dust) are switched on only after the page has
  // painted and gone idle, so the first frames only draw the content and the page appears smoothly.
  // On devices that cannot draw them smoothly they are switched off again (see effectsQuality).
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (prefersLiteEffects()) {
      enableLiteEffects();
      return;
    }
    let stopWatching = () => {};
    const cancel = afterFirstPaint(() => {
      root.dataset.fx = 'on';
      stopWatching = watchFrameRate(() => {
        enableLiteEffects();
        delete root.dataset.fx;
      });
    });
    return () => {
      cancel();
      stopWatching();
    };
  }, []);
  // Fetch the split-out parts (dialogs, reply formatting) once the page is idle.
  useEffect(() => {
    const idle = window.requestIdleCallback
      ? window.requestIdleCallback(() => prefetchLazyParts(), { timeout: 2500 })
      : window.setTimeout(prefetchLazyParts, 1200);
    const clearFlag = window.setTimeout(clearUpdateReloadFlag, 10000);
    return () => {
      if (window.cancelIdleCallback) window.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
      window.clearTimeout(clearFlag);
    };
  }, []);
  // One soft light for the whole window. It eases toward the pointer, so the glow flows across the
  // sidebar and the chat as a single surface. Skipped on touch screens and for reduced motion.

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (
      window.matchMedia('(pointer: coarse)').matches ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    const light = root.querySelector<HTMLElement>('.cursor-light');
    const dots = root.querySelector<HTMLElement>('.dots');
    let targetX = window.innerWidth * 0.5;
    let targetY = window.innerHeight * 0.3;
    let currentX = targetX;
    let currentY = targetY;
    let frame = 0;

    const tick = () => {
      currentX += (targetX - currentX) * 0.12;
      currentY += (targetY - currentY) * 0.12;

      // Move only the two layers that react, with transforms. Setting CSS variables on the root
      // made the browser restyle the whole page on every frame.
      if (light) light.style.transform = `translate3d(${currentX.toFixed(1)}px, ${currentY.toFixed(1)}px, 0)`;
      if (dots) {
        const nx = (currentX / window.innerWidth) * 2 - 1;
        const ny = (currentY / window.innerHeight) * 2 - 1;
        dots.style.transform = `translate3d(${(nx * -9).toFixed(2)}px, ${(ny * -9).toFixed(2)}px, 0)`;
      }

      const settled = Math.abs(targetX - currentX) < 0.4 && Math.abs(targetY - currentY) < 0.4;
      frame = settled ? 0 : window.requestAnimationFrame(tick);
    };

    const handleMove = (event: PointerEvent) => {
      targetX = event.clientX;
      targetY = event.clientY;
      if (!frame) frame = window.requestAnimationFrame(tick);
    };

    tick();
    window.addEventListener('pointermove', handleMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.cancelAnimationFrame(frame);
    };
  }, []);

  // Ctrl/Cmd + K opens the quick actions menu (signed-in users only).
  useEffect(() => {
    if (!isAuthenticated) {
      setPaletteOpen(false);
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isAuthenticated]);

  // Load chats when authenticated
  useEffect(() => {
    if (status === 'authenticated') {
      loadChats();
    }
  }, [status, loadChats]);

  // A returning user may open Log in while the (slow) session check is still running. If the check
  // then finds they are signed in after all, close the dialog; a message they typed is still sent.
  useEffect(() => {
    if (!isAuthenticated) return;
    authSucceeded.current = false;
    setAuthModal(null);
  }, [isAuthenticated]);
  // When user logs out, clear private state
  useEffect(() => {
    if (wasAuthenticated.current && !isAuthenticated) {
      // Signed out: replies still being written are stopped (their views are gone), and unsent
      // drafts are removed so the next person on this tab never sees them.
      liveReplies.current.forEach((live) => live.controller.abort());
      clearDrafts();
      messageCache.current.clear();
      showChatInUrl(null, { replace: true });
      openedChatFromUrl.current = false;
      activeViewRevision.current += 1;
      setViewRevision(activeViewRevision.current);
      messageLoadRevision.current += 1;
      chatsLoadRevision.current += 1;
      activeChatRef.current = null;
      setChats([]);
      setMessages([]);
      setActiveChatId(null);
      setLoadingMessages(false);
      setError(null);
    }
    wasAuthenticated.current = isAuthenticated;
  }, [isAuthenticated]);

  // After login via modal completes (isAuthenticated flips to true),
  // send the pending message if one was queued
  useEffect(() => {
    if (isAuthenticated && pendingMessage) {
      const msg = pendingMessage;
      setPendingMessage(null);
      handleSend(msg);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, pendingMessage]);

  // "fromUrl": the address bar already shows this chat (refresh, link, Back/Forward button).
  const handleSelectChat = useCallback(
    (chatId: string, options?: { fromUrl?: boolean }) => {
      if (!isAuthenticated) {
        setAuthModal('login');
        return;
      }
      if (!options?.fromUrl) showChatInUrl(chatId);
      if (chatId === activeChatRef.current) {
        setSidebarOpen(false);
        return;
      }
      activeViewRevision.current += 1;
      setViewRevision(activeViewRevision.current);
      activeChatRef.current = chatId;
      setActiveChatId(chatId);
      setMessages([]);
      setError(null);
      // An example prompt that was put in the box but not sent belongs to the chat it was meant for.
      setComposerSeed(undefined);
      setSidebarOpen(false);
      loadMessages(chatId);
    },
    [isAuthenticated, loadMessages],
  );

  const handleNewChat = useCallback((options?: { fromUrl?: boolean }) => {
    if (!isAuthenticated) {
      setAuthModal('login');
      return;
    }
    if (!options?.fromUrl) showChatInUrl(null);
    setSidebarOpen(false);
    activeViewRevision.current += 1;
      setViewRevision(activeViewRevision.current);
    messageLoadRevision.current += 1;
    activeChatRef.current = null;
    setActiveChatId(null);
    setMessages([]);
    setLoadingMessages(false);
    setError(null);
    setComposerSeed(undefined);
  }, [isAuthenticated]);

  // The open chat's messages are remembered as they change (after each finished reply), so coming
  // back to it later shows the latest state at once.
  useEffect(() => {
    if (!activeChatId || messages.length === 0 || messages.some((message) => message.streaming)) return;
    messageCache.current.set(activeChatId, messages);
  }, [activeChatId, messages]);

  // After a refresh (or when opening a link) the chat in the address bar opens again.
  useEffect(() => {
    if (status !== 'authenticated' || openedChatFromUrl.current) return;
    openedChatFromUrl.current = true;
    const chatId = chatIdFromUrl();
    if (chatId) handleSelectChat(chatId, { fromUrl: true });
  }, [status, handleSelectChat]);

  // The browser's Back and Forward buttons move between chats.
  useEffect(() => {
    const onPopState = () => {
      if (!isAuthenticated) return;
      const chatId = chatIdFromUrl();
      if (chatId) handleSelectChat(chatId, { fromUrl: true });
      else handleNewChat({ fromUrl: true });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [isAuthenticated, handleSelectChat, handleNewChat]);

  const handleDeleteChatClick = useCallback((chatId: string) => {
    setDeleteChatId(chatId);
  }, []);

  const confirmDeleteChat = useCallback(async () => {
    if (!deleteChatId) return;
    setDeletingChat(true);
    try {
      // A reply still being written in this chat is stopped first, so it does not keep running.
      liveReplies.current.forEach((live) => {
        if (live.chatId === deleteChatId) live.controller.abort();
      });
      await apiDeleteChat(deleteChatId);
      writeDraft(deleteChatId, '');
      messageCache.current.delete(deleteChatId);
      setChats((prev) => prev.filter((c) => c.id !== deleteChatId));
      if (activeChatId === deleteChatId) {
        showChatInUrl(null, { replace: true });
        activeViewRevision.current += 1;
      setViewRevision(activeViewRevision.current);
        messageLoadRevision.current += 1;
        activeChatRef.current = null;
        setActiveChatId(null);
        setMessages([]);
        setLoadingMessages(false);
      }
      setDeleteChatId(null);
    } catch (err) {
      if (isAuthError(err)) {
        handleAuthError(err);
        return;
      }
      setError('Unable to delete conversation. Please try again.');
    } finally {
      setDeletingChat(false);
    }
  }, [deleteChatId, activeChatId, handleAuthError]);

  const confirmDeleteAllChats = useCallback(async () => {
    setDeletingAllChats(true);
    try {
      await apiDeleteAllChats();
      messageCache.current.clear();
      showChatInUrl(null, { replace: true });
      chatsLoadRevision.current += 1;
      activeViewRevision.current += 1;
      setViewRevision(activeViewRevision.current);
      messageLoadRevision.current += 1;
      activeChatRef.current = null;
      setChats([]);
      setActiveChatId(null);
      setMessages([]);
      setLoadingMessages(false);
      setError(null);
      setShowDeleteAllChats(false);
      showToast('All chats deleted');
    } catch (err) {
      if (isAuthError(err)) {
        setShowDeleteAllChats(false);
        handleAuthError(err);
        return;
      }
      setShowDeleteAllChats(false);
      showToast('Could not delete your chats. Please try again.', 'error');
    } finally {
      setDeletingAllChats(false);
    }
  }, [handleAuthError, showToast]);
  const handleSend = useCallback(
    async (content: string, options?: { webSearch?: boolean; replace?: string; attachments?: PreparedAttachment[] }) => {
      const files = options?.attachments ?? [];
      if (!content.trim() && files.length === 0) return;
      // Regenerate or edit: the saved id of the latest user message, which this exchange replaces.
      const replaceId = options?.replace;

      if (!isAuthenticated) {
        setPendingMessage(content);
        setAuthModal('login');
        return;
      }

      // One reply at a time per chat screen.
      const requestView = activeViewRevision.current;
      if (Array.from(liveReplies.current.values()).some((live) => live.ownerView === requestView)) return;

      setError(null);
      setComposerSeed(undefined);

      const requestChatId = activeChatRef.current;
      // Attached files show on the message at once; an image keeps its preview for this visit.
      const shownFiles = files.map((file) => ({ kind: file.kind, name: file.name, previewUrl: file.dataUrl }));
      const userMsg: NormalizedMessage = {
        id: generateId(),
        role: 'user',
        content,
        ...(shownFiles.length ? { attachments: shownFiles } : {}),
      };
      // The reply appears at once (with the thinking animation) and fills in as it is written.
      const replyId = generateId();
      const live: LiveReply = {
        controller: new AbortController(),
        chatId: requestChatId,
        ownerView: requestView,
        userMsg,
        reply: { id: replyId, role: 'assistant', content: '', streaming: true },
        saved: false,
        replaces: replaceId,
      };
      // The exchange being replaced, kept so it can come back if the new reply fails.
      let replaced: NormalizedMessage[] = [];
      // The screen showing this reply: where it was sent from, or wherever its chat was opened again.
      const isShown = () => activeViewRevision.current === live.ownerView;
      const updateReply = (change: Partial<NormalizedMessage>) => {
        live.reply = { ...live.reply, ...change };
        if (isShown()) setMessages((prev) => prev.map((message) => (message.id === replyId ? live.reply : message)));
      };
      // Nothing was saved: the text goes back in the box so it is not lost. A regenerate needs no
      // text back (the old exchange returns), but an edited message does.
      const giveBackText = () => {
        if (!replaceId || replaced[0]?.content !== content) seedComposer(content, files.length ? files : undefined);
      };
      // Nothing was saved: the new exchange leaves the screen and a replaced one comes back.
      const removeExchange = () =>
        setMessages((prev) => [
          ...prev.filter((message) => message.id !== userMsg.id && message.id !== replyId),
          ...replaced,
        ]);
      // The server removes a new chat again when its first reply fails or is stopped before any text.
      let createdChatId: string | null = null;
      const undoNewChat = () => {
        const chatId = createdChatId;
        if (!chatId) return;
        setChats((prev) => prev.filter((chat) => chat.id !== chatId));
        if (activeChatRef.current === chatId) {
          moveDraft(chatId, NEW_CHAT_DRAFT);
          activeChatRef.current = null;
          setActiveChatId(null);
          showChatInUrl(null, { replace: true });
        }
      };

      liveReplies.current.set(replyId, live);
      syncLiveReplies();
      setMessages((prev) => {
        const at = replaceId ? prev.findIndex((message) => savedIdOf(message) === replaceId) : -1;
        if (at === -1) return [...prev, userMsg, live.reply];
        replaced = prev.slice(at);
        return [...prev.slice(0, at), userMsg, live.reply];
      });

      // The reply is revealed at a steady pace instead of in uneven bursts (see smoothText).
      const smooth = createSmoothText((visible) => updateReply({ content: visible }));

      try {
        const result = await streamReply({
          chatId: requestChatId,
          content,
          webSearch: options?.webSearch === true,
          replace: replaceId,
          attachments: files.map(({ kind, name, dataUrl, text }) => ({ kind, name, dataUrl, text })),
          signal: live.controller.signal,
          onSearching: (stage) => updateReply({ searching: stage }),
          onSources: (sources) => updateReply({ sources }),
          onChatId: ({ chatId, isNewChat, topic }) => {
            live.chatId = chatId;
            if (!isNewChat) return;
            // The new chat exists on the server now: list it and put it in the address bar right away,
            // so it can be found (and survives a refresh) while the reply is still being written.
            createdChatId = chatId;
            const now = new Date().toISOString();
            setChats((prev) =>
              prev.some((chat) => chat.id === chatId)
                ? prev
                : [{ id: chatId, title: topic || 'New Chat', model: DEFAULT_MODEL, createdAt: now, updatedAt: now }, ...prev],
            );
            if (isShown()) {
              // Text typed meanwhile stays in the box of the now-saved chat.
              moveDraft(NEW_CHAT_DRAFT, chatId);
              activeChatRef.current = chatId;
              setActiveChatId(chatId);
              showChatInUrl(chatId, { replace: true });
            }
          },
          onDelta: (piece) => smooth.push(piece),
        });

        if (result.stopped) {
          // Show everything that arrived: the server saved all of it.
          smooth.cancel();
          const text = smooth.received();
          if (!text.trim()) {
            // Stopped before the first word: nothing was saved, so the message goes back in the box.
            undoNewChat();
            if (isShown()) {
              removeExchange();
              giveBackText();
            }
            return;
          }
          // The server keeps the part written so far, so the chat continues from here.
          live.saved = true;
          updateReply({ content: text, streaming: false, stopped: true });
          // The server saves the stopped reply a moment after the connection closes.
          window.setTimeout(() => {
            if (!wasAuthenticated.current) return;
            loadChats(false);
            // The saved ids make the stopped reply usable for Regenerate and Edit.
            const chatId = live.chatId;
            if (!chatId) return;
            fetchChatMessages(chatId)
              .then((saved) => {
                const [savedUser, savedReply] = saved.slice(-2);
                if (!isShown() || savedUser?.role !== 'user' || savedReply?.role !== 'assistant') return;
                if (savedUser.content.trim() !== content.trim()) return;
                setMessages((prev) =>
                  prev.map((message) =>
                    message.id === userMsg.id
                      ? { ...message, serverId: savedUser.serverId, createdAt: savedUser.createdAt }
                      : message.id === replyId
                        ? { ...message, serverId: savedReply.serverId, createdAt: savedReply.createdAt }
                        : message,
                  ),
                );
              })
              .catch(() => {
                // Only the two buttons wait for this; opening the chat again loads the ids.
              });
          }, 800);
          return;
        }

        live.saved = true;
        // Let the last words flow in before the finished message replaces the streamed one.
        await smooth.drain();
        if (isShown()) {
          // Keep the ids already on screen so neither message is re-mounted.
          setMessages((prev) =>
            prev.map((message) =>
              message.id === userMsg.id
                ? // The image previews exist only here (the server keeps just the file names).
                  { ...result.userMessage, id: userMsg.id, attachments: userMsg.attachments ?? result.userMessage.attachments }
                : message.id === replyId
                  ? { ...result.assistantMessage, id: replyId, sources: result.assistantMessage.sources ?? live.reply.sources }
                  : message,
            ),
          );
        } else if (activeChatRef.current === result.chatId) {
          // Its chat was opened while the reply was being saved: load it again to include the reply.
          loadMessages(result.chatId);
        }
        loadChats(false);
        // Keep the usage meter in the account menu current.
        void refreshUser();
      } catch (err) {
        smooth.cancel();
        if (isAuthError(err)) {
          // The session expired. Keep the text so it is not lost, and ask the user to log in again.
          handleAuthError(err);
          seedComposer(content, files.length ? files : undefined);
          setAuthModal('login');
          return;
        }
        // The connection broke after words arrived: the server treats that like Stop and keeps what was
        // written (or the whole reply, if it finished just before). Show it as stopped and re-read the
        // chat, so the screen matches what is saved instead of offering to send the message twice.
        const partial = smooth.received();
        if (err instanceof ApiError && err.status === 0 && partial.trim()) {
          live.saved = true;
          updateReply({ content: partial, streaming: false, stopped: true });
          showToast('The connection was interrupted. The reply so far was saved.', 'error');
          const chatId = live.chatId;
          window.setTimeout(() => {
            if (!wasAuthenticated.current) return;
            loadChats(false);
            if (chatId && activeChatRef.current === chatId) loadMessages(chatId);
          }, 1200);
          return;
        }
        // A failed reply is never saved (and a new chat is removed again).
        undoNewChat();
        if (isShown()) {
          // Take it off the screen and put the message back in the box.
          removeExchange();
          giveBackText();
          setError(describeSendError(err));
        }
      } finally {
        liveReplies.current.delete(replyId);
        syncLiveReplies();
      }
    },
    [isAuthenticated, loadChats, loadMessages, fetchChatMessages, handleAuthError, seedComposer, refreshUser, syncLiveReplies, showToast],
  );

  // Stop button: ends the reply on the current screen, keeping what was written.
  const handleStop = useCallback(() => {
    for (const live of liveReplies.current.values()) {
      if (live.ownerView === activeViewRevision.current) live.controller.abort();
    }
  }, []);

  const handleExampleClick = useCallback((text: string) => {
    seedComposer(text + ' ');
  }, [seedComposer]);

  // Put one of your own messages back in the box to edit and send again.
  const handleReuse = useCallback((text: string) => seedComposer(text), [seedComposer]);

  // Regenerate and Edit work on the latest exchange once the server has saved it (its ids are known).
  const latestExchange = useMemo(() => {
    const [question, reply] = messages.slice(-2);
    if (question?.role !== 'user' || reply?.role !== 'assistant' || reply.streaming || !question.serverId) return null;
    // Images are not stored, so a message with files cannot be sent again the same way.
    if (question.attachments?.length) return null;
    return { replace: question.serverId, content: question.content };
  }, [messages]);
  const handleRegenerate = useCallback(() => {
    if (latestExchange) void handleSend(latestExchange.content, { replace: latestExchange.replace });
  }, [latestExchange, handleSend]);
  const handleEditLatest = useCallback(
    (text: string) => {
      if (latestExchange) void handleSend(text, { replace: latestExchange.replace });
    },
    [latestExchange, handleSend],
  );

  const handleLogout = useCallback(async () => {
    try {
      await apiLogout();
    } catch {
      // proceed regardless
    } finally {
      forgetGoogleSession();
      logoutFrontend();
    }
  }, [logoutFrontend]);

  const handleDeleteAccount = useCallback(async () => {
    setDeletingAccount(true);
    try {
      await apiDeleteAccount();
      forgetGoogleSession();
      logoutFrontend();
      setShowDeleteAccount(false);
    } catch (err) {
      if (isAuthError(err)) {
        handleAuthError(err);
        return;
      }
      setError('Unable to delete account. Please try again.');
    } finally {
      setDeletingAccount(false);
    }
  }, [logoutFrontend, handleAuthError]);

  const activeChat = chats.find((c) => c.id === activeChatId);
  const headerTitle = activeChat?.title || 'New Chat';
  const activeChatTitle = activeChat?.title;

  const handleCopyConversation = async () => {
    try {
      await navigator.clipboard.writeText(conversationToPlainText(headerTitle, messages));
      showToast('Conversation copied to clipboard');
    } catch {
      showToast('Could not copy. Your browser blocked clipboard access.', 'error');
    }
  };

  const handleExportConversation = () => {
    downloadTextFile(makeFilename(headerTitle, 'md'), conversationToMarkdown(headerTitle, messages));
    showToast('Chat exported as a Markdown file');
  };

  // Show the conversation name in the browser tab, so several Sova tabs can be told apart.
  useEffect(() => {
    document.title = activeChatTitle ? `${activeChatTitle} · Sova` : APP_TITLE;
  }, [activeChatTitle]);

  const closeAuthModal = () => {
    setAuthModal(null);
    // A successful sign-in keeps the message a visitor typed, because it is sent right after.
    // If the dialog is simply closed, the text goes back into the message box instead of being lost.
    if (!authSucceeded.current && pendingMessage) {
      seedComposer(pendingMessage);
    }
    if (!authSucceeded.current) setPendingMessage(null);
    authSucceeded.current = false;
  };

  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  const authDialogs = (
    <>
      {authModal === 'login' && (
        <LoginDialog
          onClose={closeAuthModal}
          onSuccess={() => {
            authSucceeded.current = true;
          }}
          onNavigate={(page) => setAuthModal(page)}
        />
      )}
      {authModal === 'signup' && (
        <SignupDialog
          onClose={closeAuthModal}
          onSuccess={() => {
            authSucceeded.current = true;
          }}
          onNavigate={(page) => setAuthModal(page)}
        />
      )}
      {isAuthenticated && user && settingsOpen && (
        <SettingsDialog
          user={user}
          chatCount={chats.length}
          isSending={isAnyReplyStreaming}
          onClose={closeSettings}
          onProfileSaved={(profile, message) => {
            // Keep fields the server does not send (for example the id). The age is taken from the
            // reply even when missing, because a removed age is simply left out of it.
            setUser((current) => (current ? { ...current, ...profile, age: profile.age } : current));
            showToast(message ?? 'Saved');
          }}
          onPasswordChanged={() => showToast('Password changed. Other devices were signed out.')}
          onPasswordSet={() => {
            setUser((current) => (current ? { ...current, hasPassword: true } : current));
            showToast('Password set. You can now also sign in with your email.');
          }}
          onSignedOutOthers={() => showToast('Signed out of all other devices')}
          onDeleteAllChats={() => {
            setSettingsOpen(false);
            setShowDeleteAllChats(true);
          }}
          onDeleteAccount={() => {
            setSettingsOpen(false);
            setShowDeleteAccount(true);
          }}
        />
      )}
    </>
  );

  // Not signed in? The visitor can still type. Sending asks them to sign in first.
  const showWelcome = messages.length === 0 && !loadingMessages && !isSending;

  const composer = (
    <MessageInput
      draftKey={activeChatId ?? NEW_CHAT_DRAFT}
      onSend={handleSend}
      onStop={handleStop}
      disabled={checkingSession}
      isSending={isSending}
      // Files need an account (they are sent with the message), so guests do not see the button.
      canAttach={isAuthenticated}
      seed={composerSeed}
    />
  );
  return (
    <div
      ref={rootRef}
      className="surface-app relative flex h-[100dvh] overflow-hidden"
    >
      <div className="atmosphere" aria-hidden="true">
        <span className="orb orb-a" />
        <span className="orb orb-b" />
        <span className="orb orb-c" />
        <span className="dots" />
        <span className="cursor-light" />
        <span className="grain" />
      </div>

      <div
        // Only this width animates (the chat panel's margins stay the same), with an even curve, so the
        // chat slides steadily instead of jumping. The sidebar inside keeps its width, so it never reflows.
        className={`sidebar-slot shrink-0 md:relative md:z-10 md:flex md:flex-none md:overflow-hidden md:transition-[width,opacity,visibility] md:duration-300 md:ease-[cubic-bezier(0.4,0,0.2,1)] ${
          sidebarCollapsed ? 'md:invisible md:w-0 md:opacity-0' : 'md:w-[296px] md:opacity-100'
        }`}
      >
        <Sidebar
          chats={chats}
          activeChatId={activeChatId}
          onSelectChat={handleSelectChat}
          onPrefetchChat={prefetchChat}
          onNewChat={handleNewChat}
          onDeleteChat={handleDeleteChatClick}
          onLogout={handleLogout}
          onOpenSettings={() => setSettingsOpen(true)}
          onLogin={() => setAuthModal('login')}
          onSignup={() => setAuthModal('signup')}
          isMobileOpen={sidebarOpen}
          onCloseMobile={() => setSidebarOpen(false)}
          loadingChats={loadingChats}
        />
      </div>

      <div
        // The same 8px margins with the sidebar open or closed: nothing else moves while it slides.
        className="surface-main relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden md:m-2 md:rounded-[22px] md:border md:border-black/[0.06] md:shadow-[0_10px_40px_-18px_rgba(0,0,0,0.25)] dark:md:border-white/[0.06] dark:md:shadow-[0_20px_54px_-20px_rgba(0,0,0,0.85)]"
      >
        <div className="panel-fx" aria-hidden="true">
          <span className="rays" />
          {DUST.map((mote, index) => (
            <span
              key={index}
              className="dust"
              style={
                {
                  left: `${mote.left}%`,
                  '--s': `${mote.size}px`,
                  '--d': `${mote.duration}s`,
                  '--delay': `-${mote.delay}s`,
                  '--dx': `${mote.drift}px`,
                } as React.CSSProperties
              }
            />
          ))}
        </div>

        {/* Header: sidebar control, conversation title, and quick actions */}
        <header className="chat-header absolute inset-x-0 top-0 z-20 flex h-14 items-center gap-1 px-2.5">
          <button
            onClick={() => setSidebarOpen(true)}
            className={`icon-button md:hidden ${isAuthenticated ? '' : 'hidden'}`}
            aria-label="Open sidebar"
          >
            <Menu className="h-5 w-5" />
          </button>
          <button
            onClick={() => {
              // While the sidebar slides, the blurred glass is redrawn on every frame, which made the
              // slide lag on slower computers. It is paused for the slide (see .is-sliding in index.css).
              const root = rootRef.current;
              if (root) {
                root.classList.add('is-sliding');
                window.clearTimeout(slideTimer.current);
                slideTimer.current = window.setTimeout(() => root.classList.remove('is-sliding'), 340);
              }
              setSidebarCollapsed((value) => !value);
            }}
            className={`icon-button hidden ${isAuthenticated ? 'md:flex' : ''}`}
            aria-label="Toggle sidebar"
          >
            {sidebarCollapsed ? (
              <PanelLeft className="h-[18px] w-[18px]" />
            ) : (
              <PanelLeftClose className="h-[18px] w-[18px]" />
            )}
          </button>
          {isAuthenticated && sidebarCollapsed && (
            <button
              onClick={() => handleNewChat()}
              className="icon-button hidden md:flex"
              aria-label="Start a new chat"
              title="New chat"
            >
              <PenSquare className="h-[18px] w-[18px]" />
            </button>
          )}

          <div className="ml-1.5 flex min-w-0 flex-1 items-center">
            {activeChatId ? (
              <span
                key={activeChatId}
                className="fade-up truncate text-[13.5px] font-medium tracking-[-0.01em] text-gray-800 dark:text-gray-100"
              >
                {headerTitle}
              </span>
            ) : (
              <span className="flex items-center gap-2 text-[13.5px] font-medium tracking-[-0.01em] text-gray-500 dark:text-gray-400">
                <BrandMark className="h-[18px] w-[18px]" />
                Sova AI
              </span>
            )}
          </div>

          <div className="flex flex-shrink-0 items-center gap-0.5">
            {activeChatId && messages.length > 0 && (
              <ChatMenu
                onCopy={handleCopyConversation}
                onExport={handleExportConversation}
                onDelete={() => handleDeleteChatClick(activeChatId)}
              />
            )}
            {!isAuthenticated && status !== 'checking' && (
              <div
                className="auth-pill mr-1.5"
                onPointerEnter={preloadGoogleSignIn}
                onTouchStart={preloadGoogleSignIn}
                onFocus={preloadGoogleSignIn}
              >
                <button onClick={() => setAuthModal('login')} className="auth-pill-login">
                  Log in
                </button>
                <button onClick={() => setAuthModal('signup')} className="auth-pill-signup">
                  Sign up
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            {/* Signed-in users switch the theme in the account menu. */}
            {!isAuthenticated && (
              <button
                onClick={toggleTheme}
                className="icon-button"
                aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              >
                {theme === 'dark' ? (
                  <Sun className="h-[18px] w-[18px]" />
                ) : (
                  <Moon className="h-[18px] w-[18px]" />
                )}
              </button>
            )}
            {isAuthenticated && (
              <button onClick={() => handleNewChat()} className="icon-button md:hidden" aria-label="New chat">
                <PenSquare className="h-[18px] w-[18px]" />
              </button>
            )}
          </div>
        </header>
        <div className="relative z-[1] flex min-h-0 w-full min-w-0 flex-1 flex-col">
          {showWelcome ? (
            <EmptyState
              onExampleClick={handleExampleClick}
              name={isAuthenticated ? user?.preferences?.nickname?.trim() || getFirstName(user?.name) : undefined}
            >
              {composer}
            </EmptyState>
          ) : (
            <MessageList
              messages={messages}
              isLoadingResponse={isSending}
              errorMessage={error}
              onDismissError={() => setError(null)}
              onFollowUp={handleSend}
              onReuse={handleReuse}
              onEditLatest={latestExchange && !isSending ? handleEditLatest : undefined}
              onRegenerate={latestExchange && !isSending ? handleRegenerate : undefined}
            />
          )}

          {loadingMessages && messages.length === 0 && (
            <div className="flex flex-1 items-center justify-center">
              <div className="flex flex-col items-center gap-2 text-gray-400">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary-500 border-t-transparent" />
                <span className="text-sm">Loading messages…</span>
              </div>
            </div>
          )}

          {(error || authError) && messages.length === 0 && !loadingMessages && (
            <div className="mx-auto mb-3 w-full max-w-3xl px-4 sm:px-6" role="alert">
              <div className="flex items-start gap-3 rounded-lg border border-error-200 bg-error-50 px-4 py-3 text-sm text-error-700 dark:border-error-500/30 dark:bg-error-500/10 dark:text-error-400">
                <span className="min-w-0 flex-1">{error || authError}</span>
                {error && (
                  <button
                    type="button"
                    onClick={() => setError(null)}
                    className="-mr-1 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100"
                    aria-label="Dismiss message"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          )}

          {!showWelcome && composer}
        </div>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        chats={chats}
        activeChatId={activeChatId}
        isAuthenticated={isAuthenticated}
        theme={theme}
        onSelectChat={handleSelectChat}
        onNewChat={handleNewChat}
        onToggleTheme={toggleTheme}
        onLogin={() => setAuthModal('login')}
        onLogout={handleLogout}
      />

      {authDialogs}

      {/* Delete chat confirmation */}
      <ConfirmDialog
        open={deleteChatId !== null}
        title="Delete conversation?"
        message="This conversation and all its messages will be permanently deleted."
        confirmLabel="Delete"
        variant="danger"
        loading={deletingChat}
        onConfirm={confirmDeleteChat}
        onCancel={() => setDeleteChatId(null)}
      />

      {/* Delete all chats confirmation */}
      <ConfirmDialog
        open={showDeleteAllChats}
        title="Delete all chats?"
        message="Every conversation and all of its messages will be permanently deleted. This cannot be undone."
        confirmLabel="Delete all chats"
        variant="danger"
        loading={deletingAllChats}
        onConfirm={confirmDeleteAllChats}
        onCancel={() => setShowDeleteAllChats(false)}
      />
      {/* Delete account confirmation */}
      <ConfirmDialog
        open={showDeleteAccount}
        title="Delete account?"
        message="Are you sure you want to permanently delete your account and associated data? This action cannot be undone."
        confirmLabel="Delete account"
        variant="danger"
        loading={deletingAccount}
        onConfirm={handleDeleteAccount}
        onCancel={() => setShowDeleteAccount(false)}
      />
    </div>
  );
}
