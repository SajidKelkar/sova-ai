// Decides whether this device can draw the decorative effects (live blur, glowing background, dust)
// smoothly. With graphics acceleration they cost nothing; without it (acceleration switched off,
// old laptops, virtual machines) they drop the whole page to a few frames per second, so streaming
// replies and scrolling stutter. Then the app switches to "lite" effects (see .fx-lite in index.css).

const LITE_KEY = 'sova-fx-lite';
// Below this many frames per second, with the effects on, they are switched off.
const MIN_FPS = 30;
// Every device draws slowly for the first second or so (fonts, scripts, the effects fading in), so
// measuring waits until the page has settled. Effects are only switched off if two measurements in a
// row are slow, so one hiccup on a fast device never turns them off.
const START_DELAY_MS = 1800;
const SAMPLE_MS = 1000;
const SLOW_SAMPLES_NEEDED = 2;

/** True if this tab already found the effects too slow (they then stay off on reload). */
export function prefersLiteEffects(): boolean {
  try {
    return sessionStorage.getItem(LITE_KEY) === '1';
  } catch {
    return false;
  }
}

export function enableLiteEffects() {
  document.documentElement.classList.add('fx-lite');
  try {
    sessionStorage.setItem(LITE_KEY, '1');
  } catch {
    // Ignore: it is then measured again on the next load.
  }
}

/**
 * Counts frames for a moment while the page is visible and calls `onSlow` if the rate is too low.
 * A hidden tab draws no frames, so measuring waits until the tab is visible. Returns a cancel function.
 */
export function watchFrameRate(onSlow: () => void): () => void {
  let cancelled = false;
  let frame = 0;
  let timer = 0;
  let slowSamples = 0;

  const measure = () => {
    if (cancelled) return;
    if (document.hidden) {
      document.addEventListener('visibilitychange', measure, { once: true });
      return;
    }
    let frames = 0;
    const started = performance.now();
    const count = (now: number) => {
      if (cancelled) return;
      // The tab was hidden meanwhile: the count means nothing, try again when it is visible.
      if (document.hidden) {
        document.addEventListener('visibilitychange', measure, { once: true });
        return;
      }
      frames += 1;
      if (now - started < SAMPLE_MS) {
        frame = window.requestAnimationFrame(count);
        return;
      }
      const fps = (frames * 1000) / (now - started);
      if (fps >= MIN_FPS) return; // Smooth: keep the effects.
      slowSamples += 1;
      if (slowSamples >= SLOW_SAMPLES_NEEDED) onSlow();
      else measure();
    };
    frame = window.requestAnimationFrame(count);
  };

  timer = window.setTimeout(measure, START_DELAY_MS);
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
    window.cancelAnimationFrame(frame);
    document.removeEventListener('visibilitychange', measure);
  };
}
