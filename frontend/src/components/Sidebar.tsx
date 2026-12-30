import { useEffect, useMemo, useRef, useState } from 'react';
import {
  MessageSquare,
  Trash2,
  LogOut,
  ChevronDown,
  X,
  User as UserIcon,
  LogIn,
  PenSquare,
  Settings as SettingsIcon,
} from 'lucide-react';
import { getAccountStats, type AccountStats } from '@/api/auth';
import { useAuth } from '@/context/AuthContext';
import type { NormalizedChat } from '@/api/chat';
import { groupChatsByDate } from '@/lib/chatGroups';
import { formatDuration } from '@/lib/format';
import { BrandMark } from './BrandMark';

interface SidebarProps {
  chats: NormalizedChat[];
  activeChatId: string | null;
  onSelectChat: (chatId: string) => void;
  /** Starts loading a chat the pointer rests on, so it opens instantly. */
  onPrefetchChat?: (chatId: string) => void;
  onNewChat: () => void;
  onDeleteChat: (chatId: string) => void;
  onLogout: () => void;
  onOpenSettings: () => void;
  onLogin: () => void;
  onSignup: () => void;
  isMobileOpen: boolean;
  onCloseMobile: () => void;
  loadingChats: boolean;
}

// A few motes of dust drifting up the sidebar, like the chat area (fixed, so the same on every render).
const SIDEBAR_DUST = Array.from({ length: 7 }, (_, index) => ({
  left: (index * 41 + 9) % 92,
  size: 1.5 + ((index * 13) % 2),
  duration: 20 + ((index * 7) % 12),
  delay: (index * 6) % 26,
  drift: (index % 2 === 0 ? 1 : -1) * (8 + ((index * 11) % 18)),
}));

const compactNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
function formatCount(value: number): string {
  return value < 1000 ? String(value) : compactNumber.format(value);
}

function formatMemberSince(createdAt?: string): string | null {
  if (!createdAt) return null;
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  return `Member since ${date.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`;
}

// The Google profile photo when there is one, otherwise the first letter of the name.
function Avatar({ url, initial, className }: { url?: string | null; initial: string; className: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  if (url && !failed) {
    return (
      <img
        src={url}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`rounded-full object-cover ${className}`}
      />
    );
  }
  return (
    <div className={`flex items-center justify-center rounded-full bg-brand-1 font-semibold text-brand-on ${className}`}>
      {initial || <UserIcon className="h-4 w-4" />}
    </div>
  );
}

export function Sidebar({
  chats,
  activeChatId,
  onSelectChat,
  onPrefetchChat,
  onNewChat,
  onDeleteChat,
  onLogout,
  onOpenSettings,
  onLogin,
  onSignup,
  isMobileOpen,
  onCloseMobile,
  loadingChats,
}: SidebarProps) {
  const { user, isAuthenticated, status } = useAuth();
  const checkingSession = status === 'checking';
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close the account menu when clicking elsewhere or pressing Escape.
  useEffect(() => {
    if (!menuOpen) return;

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  // Chat and message counts, fetched fresh each time the menu opens.
  const [stats, setStats] = useState<AccountStats | null>(null);
  const [statsFailed, setStatsFailed] = useState(false);
  useEffect(() => {
    if (!menuOpen || !isAuthenticated) return;
    let current = true;
    setStatsFailed(false);
    getAccountStats()
      .then((result) => {
        if (current) setStats(result);
      })
      .catch(() => {
        if (current) setStatsFailed(true);
      });
    return () => {
      current = false;
    };
  }, [menuOpen, isAuthenticated]);

  // Never leave the menu open after logging out (and forget the previous user's numbers).
  useEffect(() => {
    if (!isAuthenticated) setStats(null);
  }, [isAuthenticated]);
  useEffect(() => {
    if (!isAuthenticated) setMenuOpen(false);
  }, [isAuthenticated]);

  const groups = useMemo(() => groupChatsByDate(chats), [chats]);

  // Usage meter (tokens are abstract for people, so only a percentage and the reset time are shown).
  const usage = user?.usage;
  const tokenLimit = usage?.tokenLimit;
  const hasUsage = typeof tokenLimit === 'number' && tokenLimit > 0;
  const percentUsed = hasUsage
    ? Math.min(100, Math.round(((usage?.tokenUsed ?? 0) / tokenLimit) * 100))
    : 0;
  const resetMs = usage?.resetAt ? new Date(usage.resetAt).getTime() - Date.now() : NaN;
  const resetText = Number.isFinite(resetMs) && resetMs > 0 ? formatDuration(resetMs) : null;

  const initial = (user?.name || user?.email || '').trim().charAt(0).toUpperCase();
  const profileDetails = [
    typeof user?.age === 'number' ? `Age ${user.age}` : null,
    formatMemberSince(user?.createdAt),
  ]
    .filter(Boolean)
    .join(' · ');

  // Running counter so rows animate in one after the other (capped, so long lists do not lag).
  let rowIndex = 0;

  return (
    <>
      {isMobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/50 backdrop-blur-[2px] md:hidden"
          onClick={onCloseMobile}
        />
      )}

      <aside
        className={`surface-sidebar panel-in fixed inset-y-0 left-0 z-40 flex w-[288px] flex-col transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] md:relative md:my-2 md:ml-2 md:translate-x-0 md:rounded-[22px] md:shadow-[0_10px_34px_-14px_rgba(0,0,0,0.2)] md:dark:shadow-[0_16px_44px_-16px_rgba(0,0,0,0.75)] ${
          isMobileOpen
            ? 'translate-x-0 shadow-[12px_0_40px_rgba(0,0,0,0.1)] dark:shadow-none'
            : '-translate-x-full'
        }`}
      >
        {/* The same light as the chat area (shafts, dotted grid, dust), quieter so the list stays easy
            to read. It shares the chat area's rules: it fades in after load and pauses while sliding. */}
        <div className="panel-fx sidebar-fx" aria-hidden="true">
          <span className="rays" />
          <span className="sidebar-grid" />
          {SIDEBAR_DUST.map((mote, index) => (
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

        {/* Header */}
        <div className="relative z-[1] flex h-16 items-center justify-between px-4">
          <div className="flex items-center gap-2.5">
            <BrandMark className="h-8 w-8 drop-shadow-[0_3px_8px_rgba(0,0,0,0.25)]" />
            <p className="text-[15px] font-semibold tracking-[-0.02em] text-gray-900 dark:text-white">
              Sova<span className="ml-1 font-medium text-gray-400 dark:text-gray-500">AI</span>
            </p>
          </div>

          <button
            onClick={onCloseMobile}
            className="press flex h-8 w-8 items-center justify-center rounded-lg text-gray-500 transition-colors duration-150 hover:bg-black/[0.05] hover:text-gray-900 dark:text-gray-400 dark:hover:bg-white/[0.08] dark:hover:text-gray-100 md:hidden"
            aria-label="Close sidebar"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {/* New Chat */}
        <div className="relative z-[1] px-3 pt-1">
          <button
            onClick={onNewChat}
            className="btn-ink sheen press group flex h-10 w-full items-center gap-2.5 rounded-xl px-3.5 text-[13px] font-semibold transition-all duration-200 hover:-translate-y-px"
          >
            <PenSquare className="h-[15px] w-[15px] transition-transform duration-300 group-hover:rotate-[-8deg] group-hover:scale-110" />
            <span>New Chat</span>
          </button>
        </div>

        {/* Recent Chats */}
        <div className="no-scrollbar relative z-[1] flex-1 overflow-y-auto px-3 pb-4 pt-5">
          {(loadingChats || checkingSession) && (
            <div className="space-y-1.5">
              {[1, 2, 3, 4].map((item) => (
                <div key={item} className="skeleton h-9 rounded-xl" />
              ))}
            </div>
          )}

          {!isAuthenticated && !loadingChats && !checkingSession && (
            <div className="px-3 py-3 text-xs leading-relaxed text-gray-500 dark:text-gray-500">
              Sign in to keep your conversations here.
            </div>
          )}

          {isAuthenticated && !loadingChats && chats.length === 0 && (
            <div className="fade-up px-3 py-3 text-xs leading-relaxed text-gray-500 dark:text-gray-500">
              Your conversations will appear here.
            </div>
          )}

          {isAuthenticated &&
            groups.map((group) => (
              <div key={group.label} className="mb-3 last:mb-0">
                <div className="mb-1 px-3 pt-1">
                  <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-gray-500 dark:text-gray-500">
                    {group.label}
                  </span>
                </div>
                <div className="space-y-0.5">
                  {group.chats.map((chat) => {
                    const delay = Math.min(rowIndex, 10) * 35;
                    rowIndex += 1;

                    return (
                      <div
                        key={chat.id}
                        style={{ animationDelay: `${delay}ms` }}
                        className={`fade-up group flex items-center gap-1 rounded-xl text-[13px] transition-all duration-200 ${
                          activeChatId === chat.id
                            ? 'bg-black/[0.07] text-gray-900 shadow-[inset_2px_0_0_rgb(var(--brand-1))] dark:bg-white/[0.09] dark:text-white'
                            : 'text-gray-600 hover:translate-x-0.5 hover:bg-black/[0.04] hover:text-gray-900 dark:text-gray-300 dark:hover:bg-white/[0.05] dark:hover:text-white'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectChat(chat.id)}
                          onPointerEnter={(event) => {
                            if (event.pointerType === 'mouse') onPrefetchChat?.(chat.id);
                          }}
                          onFocus={() => onPrefetchChat?.(chat.id)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2 text-left"
                          aria-current={activeChatId === chat.id ? 'page' : undefined}
                        >
                          <MessageSquare className="h-4 w-4 flex-shrink-0 opacity-60" />
                          <span className="truncate">{chat.title}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteChat(chat.id)}
                          className="press mr-1 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-gray-400 opacity-100 transition-all hover:bg-black/[0.07] hover:text-gray-900 focus-visible:opacity-100 dark:hover:bg-white/10 dark:hover:text-white sm:opacity-0 sm:group-hover:opacity-100 [@media(hover:none)]:!opacity-100"
                          aria-label={`Delete ${chat.title}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
        </div>

        {/* Account */}
        <div className="relative z-[1] border-t border-gray-200/70 p-2.5 dark:border-white/[0.07]">
          {checkingSession ? (
            <div className="skeleton h-[54px] rounded-xl" aria-hidden="true" />
          ) : isAuthenticated ? (
            <div className="relative" ref={menuRef}>
              <button
                onClick={() => setMenuOpen(!menuOpen)}
                className="press flex w-full items-center gap-2.5 rounded-xl border border-transparent p-2 transition-colors duration-150 hover:border-gray-200/70 hover:bg-white/70 dark:hover:border-white/[0.07] dark:hover:bg-white/[0.045]"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
              >
                <Avatar url={user?.avatarUrl} initial={initial} className="h-9 w-9 text-sm" />
                <div className="flex-1 overflow-hidden text-left">
                  <p className="truncate text-[13px] font-semibold text-gray-800 dark:text-gray-200">
                    {user?.name || user?.email || 'User'}
                  </p>
                  {hasUsage && percentUsed >= 80 ? (
                    <p className="truncate text-[11px] font-medium text-gray-900 dark:text-white">
                      {percentUsed >= 100 ? 'Limit reached' : `${percentUsed}% of your usage used`}
                      {resetText ? ` · resets in ${resetText}` : ''}
                    </p>
                  ) : (
                    <p className="truncate text-[11px] text-gray-400 dark:text-gray-500">
                      {user?.email || 'Account'}
                    </p>
                  )}
                </div>
                <ChevronDown
                  className={`h-4 w-4 text-gray-400 transition-transform duration-300 ${
                    menuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  aria-label="Account"
                  className="account-menu pop-in absolute bottom-[calc(100%+8px)] left-0 right-0 z-50 max-h-[min(640px,calc(100dvh-96px))] overflow-y-auto overscroll-contain rounded-2xl border border-gray-200/80 bg-white p-1.5 shadow-[0_16px_40px_rgba(0,0,0,0.16)] dark:border-white/[0.08] dark:bg-[#1f1f23] dark:shadow-[0_16px_40px_rgba(0,0,0,0.55)]"
                  style={{ transformOrigin: 'bottom' }}
                >
                  {/* Who is signed in */}
                  <div className="flex items-center gap-3 px-2.5 pb-3 pt-2.5">
                    <Avatar url={user?.avatarUrl} initial={initial} className="h-11 w-11 flex-shrink-0 text-base" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14px] font-semibold text-gray-900 dark:text-white">
                        {user?.name || 'User'}
                      </p>
                      <p className="truncate text-[12px] text-gray-500 dark:text-gray-400">{user?.email}</p>
                      {profileDetails && (
                        <p className="mt-0.5 truncate text-[11px] text-gray-400 dark:text-gray-500">{profileDetails}</p>
                      )}
                    </div>
                  </div>

                  {/* Numbers */}
                  <div className="mx-2.5 mb-2.5 grid grid-cols-3 divide-x divide-gray-200/80 rounded-xl border border-gray-200/70 py-2 dark:divide-white/[0.08] dark:border-white/[0.07]">
                    {[
                      { label: 'Chats', value: stats ? formatCount(stats.chatCount) : null },
                      { label: 'Messages', value: stats ? formatCount(stats.messageCount) : null },
                      { label: 'Tokens', value: formatCount(usage?.totalTokenUsed ?? 0) },
                    ].map((item) => (
                      <div key={item.label} className="px-1 text-center">
                        <p className="text-[13px] font-normal tabular-nums leading-tight text-gray-700 dark:text-gray-200">
                          {item.value ?? (statsFailed ? '–' : <span className="skeleton mx-auto block h-4 w-6 rounded" />)}
                        </p>
                        <p className="mt-0.5 text-[10px] uppercase tracking-[0.06em] text-gray-400 dark:text-gray-500">
                          {item.label}
                        </p>
                      </div>
                    ))}
                  </div>

                  {hasUsage && (
                    <div className="px-2.5 pb-2.5 pt-1">
                      <div className="flex items-center justify-between text-[11px] font-medium text-gray-500 dark:text-gray-400">
                        <span>Usage</span>
                        <span className="tabular-nums">{percentUsed}%</span>
                      </div>
                      <div
                        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-gray-200 dark:bg-white/10"
                        role="progressbar"
                        aria-label="Usage"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={percentUsed}
                      >
                        <div
                          className="h-full origin-left rounded-full bg-brand-1 transition-transform duration-700 ease-out"
                          style={{ transform: `scaleX(${percentUsed / 100})` }}
                        />
                      </div>
                      <p className="mt-1.5 text-[11px] text-gray-400 dark:text-gray-500">
                        {resetText ? `Resets in ${resetText}` : 'Resets soon'}
                      </p>
                    </div>
                  )}

                  <div className="my-1 border-t border-gray-100 dark:border-white/[0.07]" />

                  {[
                    { label: 'Settings', icon: SettingsIcon, action: onOpenSettings },
                    { label: 'Log out', icon: LogOut, action: onLogout },
                  ].map(({ label, icon: Icon, action }) => (
                    <button
                      key={label}
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        action();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] text-gray-700 transition-colors hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-white/[0.06]"
                    >
                      <Icon className="h-4 w-4 text-gray-400" />
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <button
                onClick={onLogin}
                className="press flex w-full items-center gap-2.5 rounded-xl border border-gray-200/80 bg-white/70 px-3 py-2.5 text-[13px] font-semibold text-gray-700 transition-colors duration-150 hover:border-gray-300 hover:bg-white dark:border-white/[0.1] dark:bg-white/[0.045] dark:text-gray-200 dark:hover:bg-white/[0.08]"
              >
                <LogIn className="h-4 w-4" />
                Log in
              </button>
              <button
                onClick={onSignup}
                className="press flex w-full items-center justify-center rounded-lg px-3 py-2 text-[13px] font-medium text-gray-600 transition-colors duration-150 hover:bg-black/[0.04] dark:text-gray-400 dark:hover:bg-white/[0.05]"
              >
                Create account
              </button>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
