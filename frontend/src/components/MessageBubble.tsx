import { Check, Copy, FileText, Image as ImageIcon, Pencil, RefreshCw, Square, Volume2 } from 'lucide-react';
import { Suspense, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { LazyMarkdownRenderer } from '@/lib/lazyParts';
import { ThinkingIndicator } from './LoadingIndicator';
import type { MessageSource, NormalizedMessage } from '@/api/message';
import { BrandMark } from './BrandMark';
import { IS_TOUCH_DEVICE } from '@/lib/platform';

interface MessageBubbleProps {
  message: NormalizedMessage;
  className?: string;
  /** The newest reply keeps its buttons visible; older ones show them on hover. */
  isLast?: boolean;
  /** Puts this message back into the message box so it can be edited and sent again. */
  onReuse?: (text: string) => void;
  /** Only on your latest message: edit it in place and get a new reply instead of the old one. */
  onEdit?: (text: string) => void;
  /** Only on the latest reply: write a new reply to the same question instead of this one. */
  onRegenerate?: () => void;
}

// Edits your latest message in place. Enter sends (on computers), Shift+Enter adds a line, Escape cancels.
function InlineEditor({ initial, onCancel, onSave }: { initial: string; onCancel: () => void; onSave: (text: string) => void }) {
  const [text, setText] = useState(initial);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const changed = text.trim() !== '' && text.trim() !== initial.trim();

  // Grows with its text, up to a limit, and starts with the cursor at the end.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 320)}px`;
  }, [text]);
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, []);

  const save = () => {
    if (changed) onSave(text.trim());
  };

  return (
    <form
      className="inline-editor w-full sm:max-w-[80%]"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <textarea
        ref={boxRef}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
          } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !IS_TOUCH_DEVICE) {
            // Like the message box: on phones Enter adds a line and the Send button sends.
            event.preventDefault();
            save();
          }
        }}
        aria-label="Edit your message"
        rows={1}
        maxLength={20000}
        className="inline-editor-input"
      />
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="inline-editor-btn">
          Cancel
        </button>
        <button type="submit" disabled={!changed} className="inline-editor-btn inline-editor-send">
          Send
        </button>
      </div>
    </form>
  );
}

const CAN_SPEAK = typeof window !== 'undefined' && 'speechSynthesis' in window;

// Reading Markdown symbols and code aloud sounds terrible, so reduce a reply to its prose.
function toSpeakableText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' (code block skipped) ')
    .replace(/\s?\[\d{1,2}(?:\s*,\s*\d{1,2})*\](?![(:])/g, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatTime(value?: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// Small icon buttons under a message. The label shows as a tooltip and is read by screen readers.
function ActionButton({
  label,
  onClick,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} className="msg-action" aria-label={label} title={label} aria-pressed={pressed}>
      {children}
    </button>
  );
}

// The web pages a reply is based on, numbered like the [1], [2] citations in the text. Only the site
// name is shown (no favicons, so no request goes to those sites until the user clicks).
function SourceList({ sources }: { sources: MessageSource[] }) {
  return (
    <div className="sources mt-3" aria-label="Sources">
      {sources.map((source, index) => {
        const host = new URL(source.url).hostname.replace(/^www\./, '');
        return (
          <a
            key={source.url}
            href={source.url}
            target="_blank"
            rel="noopener noreferrer nofollow"
            referrerPolicy="no-referrer"
            className="source-chip"
            title={source.title}
          >
            <span className="source-index">{index + 1}</span>
            <span className="truncate">{host}</span>
          </a>
        );
      })}
    </div>
  );
}

// Copies text and shows a tick for two seconds.
function useCopy(text: string) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback(() => {
    if (!text) return;
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 2000);
      },
      () => setCopied(false),
    );
  }, [text]);
  return { copied, copy };
}

export const MessageBubble = memo(function MessageBubble({
  message,
  className,
  isLast = false,
  onReuse,
  onEdit,
  onRegenerate,
}: MessageBubbleProps) {
  const [speaking, setSpeaking] = useState(false);
  const [editing, setEditing] = useState(false);
  // The editor closes if this message stops being editable (for example a reply started elsewhere).
  const isEditing = editing && Boolean(onEdit);
  const isSpeakingRef = useRef(false);
  const { copied, copy } = useCopy(message.content);

  const isUser = message.role === 'user';
  // A reply that is still being written: the thinking animation until the first words arrive, then
  // the text with a caret. The buttons appear once it is complete.
  const isStreaming = Boolean(message.streaming);
  const isWaitingForFirstWords = isStreaming && !message.content;
  const timeLabel = useMemo(() => formatTime(message.createdAt), [message.createdAt]);

  // Stop reading aloud if this message disappears (for example when switching chats).
  useEffect(
    () => () => {
      if (isSpeakingRef.current) window.speechSynthesis.cancel();
    },
    [],
  );

  const handleSpeak = useCallback(() => {
    if (!CAN_SPEAK) return;

    if (isSpeakingRef.current) {
      window.speechSynthesis.cancel();
      isSpeakingRef.current = false;
      setSpeaking(false);
      return;
    }

    const spokenText = toSpeakableText(message.content);
    if (!spokenText) return;

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(spokenText);
    utterance.lang = document.documentElement.lang || navigator.language || 'en-US';

    const finish = () => {
      isSpeakingRef.current = false;
      setSpeaking(false);
    };
    utterance.onend = finish;
    utterance.onerror = finish;

    isSpeakingRef.current = true;
    setSpeaking(true);
    window.speechSynthesis.speak(utterance);
  }, [message.content]);

  if (isUser) {
    return (
      <div className={`conversation-message group px-4 py-3 sm:px-6 ${className || ''}`}>
        <div className="mx-auto flex max-w-4xl flex-col items-end">
          {isEditing && onEdit ? (
            <InlineEditor
              initial={message.content}
              onCancel={() => setEditing(false)}
              onSave={(text) => {
                setEditing(false);
                onEdit(text);
              }}
            />
          ) : (
          <>
          {message.attachments && message.attachments.length > 0 && (
            <ul className="message-files" aria-label="Attached files">
              {message.attachments.map((file, index) =>
                file.kind === 'image' && file.previewUrl ? (
                  <li key={index}>
                    <img src={file.previewUrl} alt={file.name} className="message-image" />
                  </li>
                ) : (
                  <li key={index} className="attachment-chip" title={file.name}>
                    <span className="attachment-icon">
                      {file.kind === 'image' ? <ImageIcon className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
                    </span>
                    <span className="min-w-0 truncate pr-1">{file.name}</span>
                  </li>
                ),
              )}
            </ul>
          )}
          {message.content && (
          <div className="user-message max-w-[85%] rounded-[22px] rounded-br-md px-[18px] py-2.5 sm:max-w-[72%]">
            <p className="whitespace-pre-wrap break-words">{message.content}</p>
          </div>
          )}
          <div className="msg-actions msg-actions-hover mt-1 flex items-center gap-0.5">
            {timeLabel && <span className="mr-1 text-[11px] text-gray-400 dark:text-gray-500">{timeLabel}</span>}
            {onEdit ? (
              <ActionButton label="Edit message" onClick={() => setEditing(true)}>
                <Pencil className="h-3.5 w-3.5" />
              </ActionButton>
            ) : onReuse && (
              <ActionButton label="Edit and send again" onClick={() => onReuse(message.content)}>
                <Pencil className="h-3.5 w-3.5" />
              </ActionButton>
            )}
            <ActionButton label={copied ? 'Copied' : 'Copy'} onClick={copy}>
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            </ActionButton>
          </div>
          </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`conversation-message group px-4 py-4 sm:px-6 ${className || ''}`}
      // Marks a reply that is still being written (also used by the tests).
      data-streaming={isStreaming ? 'true' : undefined}
    >
      {/* On phones the avatar sits above the reply so the text gets the full width. */}
      <div className="mx-auto flex max-w-4xl flex-col gap-2.5 sm:flex-row sm:gap-4">
        <div className={`assistant-avatar ${isWaitingForFirstWords ? 'is-thinking' : ''}`} aria-hidden="true">
          <BrandMark className="h-[18px] w-[18px]" />
        </div>

        <div className="min-w-0 flex-1 pt-[3px]">
          {isWaitingForFirstWords ? (
            <ThinkingIndicator stage={message.searching} sourceCount={message.sources?.length ?? 0} />
          ) : (
            <>
              <div
                className={`assistant-message-content min-w-0 ${isStreaming ? 'is-streaming' : ''}`}
              >
                <Suspense fallback={<div className="markdown-body whitespace-pre-wrap">{message.content}</div>}>
                  {/* Code colouring is the slow part, so it waits until the reply is complete. */}
                  <LazyMarkdownRenderer content={message.content} highlight={!isStreaming} sources={message.sources} />
                </Suspense>
              </div>

              {message.sources && message.sources.length > 0 && <SourceList sources={message.sources} />}

              {!isStreaming && message.content && (
                <div className={`msg-actions mt-2 flex items-center gap-0.5 ${isLast ? '' : 'msg-actions-hover'}`}>
                  <ActionButton label={copied ? 'Copied' : 'Copy'} onClick={copy}>
                    {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  </ActionButton>
                  {CAN_SPEAK && (
                    <ActionButton label={speaking ? 'Stop reading' : 'Read aloud'} onClick={handleSpeak} pressed={speaking}>
                      {speaking ? <Square className="h-3.5 w-3.5" fill="currentColor" strokeWidth={0} /> : <Volume2 className="h-4 w-4" />}
                    </ActionButton>
                  )}
                  {onRegenerate && (
                    <ActionButton label="Regenerate" onClick={onRegenerate}>
                      <RefreshCw className="h-4 w-4" />
                    </ActionButton>
                  )}
                  {message.stopped && <span className="ml-1.5 text-[12px] text-gray-400 dark:text-gray-500">Stopped</span>}
                  {timeLabel && <span className="ml-1.5 text-[11px] text-gray-400 dark:text-gray-500">{timeLabel}</span>}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
});
