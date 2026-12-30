import { useEffect, useRef, useState } from 'react';
import { useTheme } from '@/context/ThemeContext';
import { releaseGoogleHandler, renderGoogleButton, type GoogleButtonOptions } from '@/lib/googleIdentity';

interface GoogleButtonProps {
  text: GoogleButtonOptions['text'];
  onCredential: (credential: string) => void;
  disabled?: boolean;
}

/** Google's own "Sign in with Google" button (Google requires its official button). */
export function GoogleButton({ text, onCredential, disabled = false }: GoogleButtonProps) {
  const { theme } = useTheme();
  const slotRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const latestHandler = useRef(onCredential);
  latestHandler.current = onCredential;

  useEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;
    let cancelled = false;
    const handler = (credential: string) => latestHandler.current(credential);
    setState('loading');
    renderGoogleButton(
      slot,
      { theme: theme === 'dark' ? 'filled_black' : 'outline', text, width: slot.clientWidth || 320 },
      handler,
      () => cancelled,
    )
      .then(() => {
        if (!cancelled) setState('ready');
      })
      .catch(() => {
        if (!cancelled) setState('unavailable');
      });
    return () => {
      cancelled = true;
      releaseGoogleHandler(handler);
    };
  }, [theme, text]);

  if (state === 'unavailable') {
    return (
      <p className="rounded-xl border border-dashed border-gray-200 px-3 py-2.5 text-center text-xs text-gray-500 dark:border-white/[0.1] dark:text-gray-400">
        Google sign-in is unavailable right now (it may be blocked by your browser). You can use your email instead.
      </p>
    );
  }

  return (
    <div className={`relative min-h-[44px] ${disabled ? 'pointer-events-none opacity-60' : ''}`} aria-busy={state === 'loading'}>
      {state === 'loading' && <div className="skeleton absolute inset-0 rounded-full" aria-hidden="true" />}
      {/* Google's button is a frame drawn in a light colour scheme. When the frame's scheme differs
          from the page's (the page is dark), the browser paints it on an opaque white box, so the
          slot is forced to light to keep its corners transparent. */}
      <div ref={slotRef} className="flex w-full justify-center [color-scheme:light]" />
    </div>
  );
}