// Runs `callback` once the page's content has been painted and the browser is idle. Used to start
// non-essential work (background effects, Google's sign-in script) without slowing the first paint.
// Returns a function that cancels it.
export function afterFirstPaint(callback: () => void, extraDelayMs = 0): () => void {
  let cancelled = false;
  let timer = 0;
  let idle = 0;
  let observer: PerformanceObserver | null = null;

  const runWhenIdle = () => {
    if (cancelled) return;
    timer = window.setTimeout(() => {
      if (cancelled) return;
      if (window.requestIdleCallback) idle = window.requestIdleCallback(() => !cancelled && callback(), { timeout: 1500 });
      else callback();
    }, extraDelayMs);
  };

  const painted = () => performance.getEntriesByName('first-contentful-paint').length > 0;
  if (painted()) {
    runWhenIdle();
  } else if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('paint')) {
    observer = new PerformanceObserver((list) => {
      if (list.getEntriesByName('first-contentful-paint').length > 0) {
        observer?.disconnect();
        observer = null;
        runWhenIdle();
      }
    });
    observer.observe({ type: 'paint', buffered: true });
  } else {
    timer = window.setTimeout(runWhenIdle, 800); // Old browsers: a short, safe delay.
  }

  return () => {
    cancelled = true;
    observer?.disconnect();
    window.clearTimeout(timer);
    if (idle && window.cancelIdleCallback) window.cancelIdleCallback(idle);
  };
}