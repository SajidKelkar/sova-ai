import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowDown, X } from 'lucide-react';
import { MessageBubble } from './MessageBubble';
import type { NormalizedMessage } from '@/api/message';

interface MessageListProps {
  messages: NormalizedMessage[];
  isLoadingResponse: boolean;
  errorMessage: string | null;
  onDismissError?: () => void;
  /** Sends a follow-up question right away (used by the quick follow-up buttons). */
  onFollowUp?: (text: string) => void;
  onReuse?: (text: string) => void;
  /** Edits the latest question in place, replacing it and its reply. */
  onEditLatest?: (text: string) => void;
  /** Writes a new reply to the latest question, replacing the current one. */
  onRegenerate?: () => void;
}

// Within this distance from the bottom the view keeps following new messages.
const FOLLOW_DISTANCE_PX = 200;
// Further than this from the bottom the "jump to latest" button appears.
const JUMP_BUTTON_DISTANCE_PX = 400;

// One-tap ways to continue a conversation. They only make sense under a real answer: a reply to
// "hello" or a one-line fact gets none, and each chip is offered only where it fits the reply.
const MIN_REPLY_CHARS_FOR_FOLLOW_UPS = 450;
const LONG_REPLY_CHARS = 1100;

function followUpsFor(reply: string) {
  const hasCode = /```[\s\S]*?```/.test(reply);
  const prose = reply.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/\s+/g, ' ').trim();
  if (prose.length < MIN_REPLY_CHARS_FOR_FOLLOW_UPS && !hasCode) return [];

  const chips = [{ label: 'Explain simpler', prompt: 'Can you explain that in simpler terms?' }];
  if (prose.length >= LONG_REPLY_CHARS) {
    chips.push({ label: 'Make it shorter', prompt: 'Can you make that shorter?' });
  }
  chips.push(
    hasCode
      ? { label: 'Walk me through the code', prompt: 'Can you walk me through how this code works, step by step?' }
      : { label: 'Give an example', prompt: 'Can you give me a concrete example?' },
  );
  chips.push({ label: 'Go deeper', prompt: 'Can you go into more detail?' });
  return chips;
}

export function MessageList({
  messages,
  isLoadingResponse,
  errorMessage,
  onDismissError,
  onFollowUp,
  onReuse,
  onEditLatest,
  onRegenerate,
}: MessageListProps) {
  const endRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousMessageIds = useRef(new Set(messages.map((message) => message.id)));
  // Starts at 0 so a list that mounts with a loaded conversation counts as a bulk load and opens at the end.
  const previousMessageCount = useRef(0);
  // Whether the user was at the bottom before the newest content appeared. It is tracked on
  // scroll, because measuring after the new content rendered always looks "far from the bottom".
  const followLatest = useRef(true);
  // Messages that just arrived (the one you sent and the reply that starts) slide in.
  const [enteringIds, setEnteringIds] = useState<ReadonlySet<string>>(() => new Set());
  const [showJumpButton, setShowJumpButton] = useState(false);

  const handleScroll = useCallback(() => {
    const list = listRef.current;
    if (!list) return;

    const distance = list.scrollHeight - list.scrollTop - list.clientHeight;
    followLatest.current = distance < FOLLOW_DISTANCE_PX;
    setShowJumpButton(distance > JUMP_BUTTON_DISTANCE_PX);
  }, []);

  const jumpToLatest = useCallback(() => {
    followLatest.current = true;
    setShowJumpButton(false);
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, []);

  useLayoutEffect(() => {
    const added = messages.filter((message) => !previousMessageIds.current.has(message.id));
    // A whole conversation being opened is not animated, only a few new messages.
    setEnteringIds(added.length > 0 && added.length <= 2 ? new Set(added.map((m) => m.id)) : new Set());
    previousMessageIds.current = new Set(messages.map((message) => message.id));
  }, [messages]);

  useEffect(() => {
    const list = listRef.current;
    const addedCount = messages.length - previousMessageCount.current;
    const added = addedCount > 0 ? messages.slice(-addedCount) : [];
    previousMessageCount.current = messages.length;

    // Opening a saved conversation adds many messages at once. Always jump to its end.
    const isBulkLoad = addedCount > 2;
    // After the user sends something they expect to see it, wherever they were.
    const userJustSent = added.some((message) => message.role === 'user');

    if (isBulkLoad || userJustSent) {
      endRef.current?.scrollIntoView({ behavior: isBulkLoad ? 'auto' : 'smooth', block: 'nearest' });
      followLatest.current = true;
      setShowJumpButton(false);
    } else if (addedCount === 0 && followLatest.current && list) {
      // The reply grew while being written. Follow it instantly: a smooth scroll restarted on
      // every new piece of text would stutter.
      list.scrollTop = list.scrollHeight;
    } else if (followLatest.current) {
      endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      setShowJumpButton(false);
    } else if (addedCount > 0) {
      // The user is reading earlier messages. Do not pull the view away; point to the new reply.
      setShowJumpButton(true);
    }
  }, [messages, isLoadingResponse]);

  const lastMessage = messages[messages.length - 1];
  const canShowFollowUps =
    !!onFollowUp &&
    !isLoadingResponse &&
    !errorMessage &&
    lastMessage?.role === 'assistant' &&
    !lastMessage.streaming &&
    !lastMessage.stopped;
  const followUps = useMemo(
    () => (canShowFollowUps && lastMessage ? followUpsFor(lastMessage.content) : []),
    [canShowFollowUps, lastMessage],
  );
  const showFollowUps = followUps.length > 0;
  return (
    <div className="relative flex min-h-0 w-full min-w-0 flex-1 flex-col">
      <div
        ref={listRef}
        onScroll={handleScroll}
        className="min-h-0 w-full min-w-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div className="mx-auto w-full max-w-4xl pb-6 pt-[4.5rem]">
          {messages.map((msg, index) => {
            const isLastReply = msg.id === lastMessage?.id && msg.role === 'assistant';
            const isLatestQuestion = msg.role === 'user' && index === messages.length - 2 && lastMessage?.role === 'assistant';
            return (
              <MessageBubble
                key={msg.id}
                message={msg}
                className={enteringIds.has(msg.id) ? 'message-enter' : undefined}
                isLast={isLastReply}
                onReuse={onReuse}
                onEdit={isLatestQuestion ? onEditLatest : undefined}
                onRegenerate={isLastReply ? onRegenerate : undefined}
              />
            );
          })}

          {showFollowUps && (
            <div
              key={lastMessage.id}
              className="fade-up flex flex-wrap gap-2 px-4 pb-2 pt-1 sm:px-6"
              aria-label="Follow-up suggestions"
              role="group"
            >
              {/* Indented by the avatar (30px) plus its gap, so the chips line up with the reply text. On
                  phones the avatar sits above the reply, so there is no indent. */}
              <div className="mx-auto flex w-full max-w-4xl flex-wrap gap-2 sm:pl-[46px]">
                {followUps.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => onFollowUp?.(item.prompt)}
                    className="press rounded-full border border-gray-200 bg-white/70 px-3.5 py-1.5 text-[12.5px] font-medium text-gray-600 transition-colors hover:border-gray-400 hover:bg-white hover:text-gray-900 dark:border-white/[0.1] dark:bg-white/[0.03] dark:text-gray-300 dark:hover:border-white/[0.3] dark:hover:bg-white/[0.07] dark:hover:text-white"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {errorMessage && (
            <div
              className="pop-in mx-4 mb-4 flex items-start gap-3 rounded-xl border border-gray-300 bg-gray-100 px-4 py-3 text-sm text-gray-800 dark:border-white/[0.14] dark:bg-white/[0.06] dark:text-gray-100 sm:mx-6"
              role="alert"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <span className="min-w-0 flex-1 font-medium">{errorMessage}</span>
              {onDismissError && (
                <button
                  type="button"
                  onClick={onDismissError}
                  className="-mr-1 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100"
                  aria-label="Dismiss message"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          )}

          <div ref={endRef} className="h-1" />
        </div>
      </div>

      {showJumpButton && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute bottom-3 left-1/2 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-600 shadow-[0_6px_18px_rgba(0,0,0,0.16)] transition-colors active:scale-95 hover:bg-gray-50 hover:text-gray-900 dark:border-white/[0.12] dark:bg-[#232327] dark:text-gray-300 dark:hover:bg-[#2a2a2f] dark:hover:text-white"
          aria-label="Scroll to latest message"
        >
          <ArrowDown className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
