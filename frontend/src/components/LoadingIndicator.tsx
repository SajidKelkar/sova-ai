import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { BrandMark } from './BrandMark';

// Free AI models can be slow. Tell the user the reply is still coming instead of leaving
// three dots on screen that look frozen.
function useElapsedSeconds() {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const intervalId = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(intervalId);
  }, []);

  return seconds;
}

/**
 * Shown next to Sova's avatar (which gets a turning ring) until the first words of a reply arrive:
 * a shimmering label and a soft wave of dots. The label changes if the model is slow, so the
 * screen never looks frozen.
 */
export function ThinkingIndicator({ searching = false, sourceCount = 0 }: { searching?: boolean; sourceCount?: number }) {
  const seconds = useElapsedSeconds();
  // While searching the web, the label says what is happening; after that it reads as usual.
  const label =
    sourceCount > 0
      ? `Reading ${sourceCount} ${sourceCount === 1 ? 'source' : 'sources'}`
      : searching
        ? 'Searching the web'
        : seconds >= 25
          ? 'Taking longer than usual, hang tight'
          : seconds >= 10
            ? 'Still thinking'
            : 'Thinking';

  return (
    <div className="thinking flex h-7 items-center gap-2.5" role="status" aria-label="Sova is thinking">
      <span className="shimmer-text text-[14px] font-medium" aria-live="polite">
        {label}
      </span>
      <span className="thinking-wave" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
    </div>
  );
}

export function FullPageLoader({
  label = 'Loading…',
}: {
  label?: string;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-white dark:bg-[#111113]">
      <div className="flex flex-col items-center gap-3">
        <div className="relative">
          <div className="absolute -inset-2 rounded-2xl bg-primary-500/10 blur-lg" />
          <div className="relative h-12 w-12 overflow-hidden rounded-2xl border border-white/80 bg-white shadow-[0_8px_25px_rgba(0,0,0,0.10)] dark:border-white/[0.08] dark:bg-white/[0.04]">
            <BrandMark className="h-full w-full" />
          </div>
        </div>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {label}
        </p>
      </div>
    </div>
  );
}

export function InlineLoader({ label }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
      <Loader2 className="h-4 w-4 animate-spin" />
      {label && <span>{label}</span>}
    </div>
  );
}
