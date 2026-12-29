import { useEffect, useState } from 'react';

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
export function ThinkingIndicator({ stage, sourceCount = 0 }: { stage?: 'web' | 'weather'; sourceCount?: number }) {
  const seconds = useElapsedSeconds();
  // While searching the web, the label says what is happening; after that it reads as usual.
  const label =
    stage === 'weather'
      ? 'Checking the live weather'
      : sourceCount > 0
      ? `Reading ${sourceCount} ${sourceCount === 1 ? 'source' : 'sources'}`
      : stage === 'web'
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
