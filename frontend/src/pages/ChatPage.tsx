import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Menu, Moon, PanelLeftClose, PanelLeft, PenSquare, Sun, X } from 'lucide-react';
import { Sidebar } from '@/components/Sidebar';
import { MessageList } from '@/components/MessageList';
import { MessageInput, type ComposerSeed } from '@/components/MessageInput';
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
import { formatDuration, getFirstName } from '@/lib/format';

const APP_TITLE = 'Sova AI: Chat Assistant';
// How often a reply that is being written is redrawn (about 20 times a second).
const STREAM_RENDER_MS = 50;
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
  // Replies being written, keyed by the view (chat screen) they were sent from. A reply keeps
  // going in the background when another chat is opened, so only its own chat is "busy".
  const replyStreams = useRef(new Map<number, AbortController>());
  const [streamingViews, setStreamingViews] = useState<readonly number[]>([]);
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
  const seedComposer = useCallback((text: string) => {
    composerSeedCounter.current += 1;
    setComposerSeed({ text, id: composerSeedCounter.current });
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
          setChats(recent);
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

  const loadMessages = useCallback(
    async (chatId: string) => {
      const requestRevision = ++messageLoadRevision.current;
      setLoadingMessages(true);
      setError(null);
      try {
        const msgs = await getMessages(chatId);
        if (
          requestRevision === messageLoadRevision.current &&
          activeChatRef.current === chatId
        ) {
          setMessages(msgs);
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
        setError('Unable to load messages. Please try again.');
        setMessages([]);
      } finally {
        if (requestRevision === messageLoadRevision.current) {
          setLoadingMessages(false);
        }
      }
    },
    [handleAuthError],
  );

  // On phones the sidebar is a drawer. Opening a login or signup dialog (or finishing it) must
  // not leave the drawer open on top of the chat.
  useEffect(() => {
    setSidebarOpen(false);
  }, [authModal, settingsOpen, isAuthenticated, paletteOpen]);

  const rootRef = useRef<HTMLDivElement>(null);

  // Guests: download Google's sign-in script in the background once the page is idle, so the
  // "Sign in with Google" button is ready the moment Log in / Sign up is opened.
  useEffect(() => {
    if (status !== 'unauthenticated') return;
    return afterFirstPaint(preloadGoogleSignIn, 600);
  }, [status]);

  // The background effects (glows, light beams, grain, dust) are switched on only after the page has
  // painted and gone idle, so the first frames only draw the content and the page appears smoothly.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    return afterFirstPaint(() => {
      root.dataset.fx = 'on';
    });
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
      // Signed out: replies still being written are stopped (their views are gone).
      replyStreams.current.forEach((controller) => controller.abort());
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

  const handleSelectChat = useCallback(
    (chatId: string) => {
      if (!isAuthenticated) {
        setAuthModal('login');
        return;
      }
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
      setSidebarOpen(false);
      loadMessages(chatId);
    },
    [isAuthenticated, loadMessages],
  );

  const handleNewChat = useCallback(() => {
    if (!isAuthenticated) {
      setAuthModal('login');
      return;
    }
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

  const handleDeleteChatClick = useCallback((chatId: string) => {
    setDeleteChatId(chatId);
  }, []);

  const confirmDeleteChat = useCallback(async () => {
    if (!deleteChatId) return;
    setDeletingChat(true);
    try {
      await apiDeleteChat(deleteChatId);
      setChats((prev) => prev.filter((c) => c.id !== deleteChatId));
      if (activeChatId === deleteChatId) {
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
    async (content: string) => {
      if (!content.trim()) return;

      if (!isAuthenticated) {
        setPendingMessage(content);
        setAuthModal('login');
        return;
      }

      const requestViewRevision = activeViewRevision.current;
      // One reply at a time per chat screen.
      if (replyStreams.current.has(requestViewRevision)) return;
      const isRequestViewActive = () => activeViewRevision.current === requestViewRevision;

      setError(null);
      setComposerSeed(undefined);

      const userMsg: NormalizedMessage = { id: generateId(), role: 'user', content };
      // The reply appears at once (with the thinking dots) and fills in as it is written.
      const replyId = generateId();
      const replyMsg: NormalizedMessage = { id: replyId, role: 'assistant', content: '', streaming: true };
      const requestChatId = activeChatRef.current;
      const updateReply = (change: Partial<NormalizedMessage>) =>
        setMessages((prev) => prev.map((message) => (message.id === replyId ? { ...message, ...change } : message)));
      const removeExchange = () =>
        setMessages((prev) => prev.filter((message) => message.id !== userMsg.id && message.id !== replyId));

      const controller = new AbortController();
      replyStreams.current.set(requestViewRevision, controller);
      setStreamingViews((views) => [...views, requestViewRevision]);
      setMessages((prev) => [...prev, userMsg, replyMsg]);

      // New text is drawn at most every STREAM_RENDER_MS (a little less often for long replies),
      // instead of re-rendering the formatted reply for every few words.
      let text = '';
      let renderTimer = 0;
      const render = () => {
        renderTimer = 0;
        if (isRequestViewActive()) updateReply({ content: text });
      };
      let streamedChatId: string | null = requestChatId;

      try {
        const result = await streamReply({
          chatId: requestChatId,
          content,
          signal: controller.signal,
          onChatId: (chatId) => {
            streamedChatId = chatId;
          },
          onDelta: (piece) => {
            text += piece;
            if (!renderTimer) {
              renderTimer = window.setTimeout(render, text.length > 6000 ? STREAM_RENDER_MS * 3 : STREAM_RENDER_MS);
            }
          },
        });
        window.clearTimeout(renderTimer);

        if (result.stopped) {
          if (!isRequestViewActive()) return;
          if (!text.trim()) {
            // Stopped before the first word: nothing was saved, so the message goes back in the box.
            removeExchange();
            seedComposer(content);
            return;
          }
          // The server keeps the part written so far, so the chat continues from here.
          updateReply({ content: text, streaming: false, stopped: true });
          if (!requestChatId && streamedChatId) {
            activeChatRef.current = streamedChatId;
            setActiveChatId(streamedChatId);
          }
          // The server saves the stopped reply a moment after the connection closes.
          window.setTimeout(() => {
            if (isRequestViewActive()) loadChats(false);
          }, 800);
          return;
        }

        if (isRequestViewActive()) {
          if (!requestChatId) {
            activeChatRef.current = result.chatId;
            setActiveChatId(result.chatId);
          }
          // Keep the ids already on screen so neither message is re-mounted.
          setMessages((prev) =>
            prev.map((message) =>
              message.id === userMsg.id
                ? { ...result.userMessage, id: userMsg.id }
                : message.id === replyId
                  ? { ...result.assistantMessage, id: replyId }
                  : message,
            ),
          );
        } else if (activeChatRef.current === result.chatId) {
          // The user went to another chat and came back to this one while it was replying.
          loadMessages(result.chatId);
        }
        loadChats(false);
        // Keep the usage meter in the account menu current.
        void refreshUser();
      } catch (err) {
        window.clearTimeout(renderTimer);
        if (isAuthError(err)) {
          // The session expired. Keep the text so it is not lost, and ask the user to log in again.
          handleAuthError(err);
          seedComposer(content);
          setAuthModal('login');
          return;
        }
        if (isRequestViewActive()) {
          // A failed reply is never saved: take it off the screen and put the message back in the box.
          removeExchange();
          seedComposer(content);
          setError(describeSendError(err));
        }
      } finally {
        replyStreams.current.delete(requestViewRevision);
        setStreamingViews((views) => views.filter((view) => view !== requestViewRevision));
      }
    },
    [isAuthenticated, loadChats, loadMessages, handleAuthError, seedComposer, refreshUser],
  );

  // Stop button: ends the reply on the current screen, keeping what was written.
  const handleStop = useCallback(() => {
    replyStreams.current.get(activeViewRevision.current)?.abort();
  }, []);

  const handleExampleClick = useCallback((text: string) => {
    seedComposer(text + ' ');
  }, [seedComposer]);

  // Reply to part of an answer: the start of it is quoted in the message box.
  const handleQuote = useCallback(
    (text: string) => {
      const flat = text.replace(/\s+/g, ' ').trim();
      const excerpt = flat.length > 280 ? `${flat.slice(0, 280)}…` : flat;
      seedComposer(`> ${excerpt}\n\n`);
    },
    [seedComposer],
  );

  // Put one of your own messages back in the box to edit and send again.
  const handleReuse = useCallback((text: string) => seedComposer(text), [seedComposer]);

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
      onSend={handleSend}
      onStop={handleStop}
      disabled={checkingSession}
      isSending={isSending}
      seed={composerSeed}
    />
  );
  return (
    <div
      ref={rootRef}
      className={`surface-app relative flex h-[100dvh] overflow-hidden ${sidebarCollapsed ? '' : 'md:gap-2'}`}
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
        className={`shrink-0 md:relative md:z-10 md:flex md:flex-none md:overflow-hidden md:transition-[width,opacity,visibility] md:duration-300 md:ease-[cubic-bezier(0.22,1,0.36,1)] ${
          sidebarCollapsed ? 'md:invisible md:w-0 md:opacity-0' : 'md:w-[296px] md:opacity-100'
        }`}
      >
        <Sidebar
          chats={chats}
          activeChatId={activeChatId}
          onSelectChat={handleSelectChat}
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
        className={`surface-main relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden transition-[margin,border-radius] duration-300 ${
          sidebarCollapsed
            ? 'md:m-1.5 md:rounded-[20px] md:border md:border-black/[0.06] md:shadow-[0_10px_40px_-18px_rgba(0,0,0,0.25)] dark:md:border-white/[0.06] dark:md:shadow-[0_20px_54px_-20px_rgba(0,0,0,0.85)]'
            : 'md:my-2 md:mr-2 md:rounded-[22px] md:border md:border-black/[0.06] md:shadow-[0_10px_40px_-18px_rgba(0,0,0,0.25)] dark:md:border-white/[0.06] dark:md:shadow-[0_20px_54px_-20px_rgba(0,0,0,0.85)]'
        }`}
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
            onClick={() => setSidebarCollapsed((value) => !value)}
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
              onClick={handleNewChat}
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
              <button onClick={handleNewChat} className="icon-button md:hidden" aria-label="New chat">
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
              onQuote={handleQuote}
              onReuse={handleReuse}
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
