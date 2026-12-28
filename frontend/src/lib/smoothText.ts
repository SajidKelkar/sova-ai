// Streamed replies arrive in uneven bursts: nothing for a moment, then a whole sentence at once.
// Showing each burst as it lands looks jumpy. This releases the received text at a steady pace,
// a few characters per frame, and speeds up when it falls behind, so the reply flows like typing
// and never lags far behind the model.

// Redraw at most this often. Each redraw re-formats the reply, so ~30 per second is smooth
// without making long replies heavy on phones.
const FRAME_MS = 33;
// The backlog is cleared within about this many frames, whatever its size.
const CATCH_UP_FRAMES = 10;
const MIN_CHARS_PER_FRAME = 2;

export interface SmoothText {
  /** Adds newly received text. */
  push: (piece: string) => void;
  /** Resolves once everything received so far is on screen. */
  drain: () => Promise<void>;
  /** All text received so far (what the server has). */
  received: () => string;
  /** Stops the animation without drawing anything more. */
  cancel: () => void;
}

export function createSmoothText(onUpdate: (visible: string) => void): SmoothText {
  const reduceMotion =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  let received = '';
  let shown = 0;
  let frame = 0;
  let lastDraw = 0;
  let cancelled = false;
  let waiters: Array<() => void> = [];

  const settle = () => {
    const done = waiters;
    waiters = [];
    done.forEach((resolve) => resolve());
  };

  const tick = (now: number) => {
    frame = 0;
    if (cancelled) return;
    if (now - lastDraw >= FRAME_MS) {
      lastDraw = now;
      const backlog = received.length - shown;
      const step = Math.max(MIN_CHARS_PER_FRAME, Math.ceil(backlog / CATCH_UP_FRAMES));
      shown = Math.min(received.length, shown + step);
      // Never stop inside a surrogate pair (half an emoji would render as a broken symbol).
      const code = received.charCodeAt(shown - 1);
      if (code >= 0xd800 && code <= 0xdbff && shown < received.length) shown += 1;
      onUpdate(received.slice(0, shown));
    }
    if (shown < received.length) {
      frame = window.requestAnimationFrame(tick);
    } else {
      settle();
    }
  };

  const schedule = () => {
    if (!frame && !cancelled) frame = window.requestAnimationFrame(tick);
  };

  return {
    push(piece) {
      if (cancelled || !piece) return;
      received += piece;
      if (reduceMotion) {
        shown = received.length;
        onUpdate(received);
        return;
      }
      schedule();
    },
    drain() {
      if (cancelled || shown >= received.length) return Promise.resolve();
      // Background tabs get no animation frames: show the rest at once instead of waiting.
      if (typeof document !== 'undefined' && document.hidden) {
        shown = received.length;
        onUpdate(received);
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        waiters.push(resolve);
        schedule();
      });
    },
    received: () => received,
    cancel() {
      cancelled = true;
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      settle();
    },
  };
}
