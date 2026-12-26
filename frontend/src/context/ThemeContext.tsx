import { createContext, useContext, useEffect, useMemo, useState, useCallback, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

type Theme = 'light' | 'dark';

export type TextSize = 'small' | 'medium' | 'large';

export const TEXT_SIZES: { id: TextSize; label: string }[] = [
  { id: 'small', label: 'Small' },
  { id: 'medium', label: 'Medium' },
  { id: 'large', label: 'Large' },
];

interface ThemeContextValue {
  theme: Theme;
  /** Pass the click event so the new theme spreads out from the button. */
  toggleTheme: (origin?: unknown) => void;
  textSize: TextSize;
  setTextSize: (size: TextSize) => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

const THEME_KEY = 'sova-theme';
const TEXT_SIZE_KEY = 'sova-text-size';

// Some browsers (private mode, strict privacy settings) refuse to touch storage. A saved setting
// is a nicety, so a blocked read or write must never stop the app from loading.
function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore: the setting just will not be remembered.
  }
}

// Dark is the default. Only an explicit choice (the toggle) switches a visitor to light.
function getInitialTheme(): Theme {
  if (typeof window === 'undefined') return 'dark';
  return readSetting(THEME_KEY) === 'light' ? 'light' : 'dark';
}

function getInitialTextSize(): TextSize {
  if (typeof window === 'undefined') return 'medium';
  const stored = readSetting(TEXT_SIZE_KEY);
  return TEXT_SIZES.some((item) => item.id === stored) ? (stored as TextSize) : 'medium';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [textSize, setTextSizeState] = useState<TextSize>(getInitialTextSize);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    writeSetting(THEME_KEY, theme);

    // Colors the browser toolbar on phones to match the app.
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#0b0b0d' : '#f5f5f5');
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.textSize = textSize;
    writeSetting(TEXT_SIZE_KEY, textSize);
  }, [textSize]);

  const toggleTheme = useCallback((origin?: unknown) => {
    const root = document.documentElement;
    const next: Theme = root.classList.contains('dark') ? 'light' : 'dark';
    const apply = () => {
      root.classList.toggle('dark', next === 'dark');
      flushSync(() => setTheme(next));
    };

    // The new theme spreads out in a circle from the toggle button. The browser animates two
    // snapshots of the page, so nothing has to re-render mid-switch and it stays smooth.
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const doc = document as Document & {
      startViewTransition?: (callback: () => void) => { ready: Promise<void>; finished: Promise<void> };

    };
    // Phones and tablets: the big circular clip was slow there and could stall at the bottom of the
    // screen (behind the browser toolbar), so they get a quick cross-fade instead.
    const touchScreen =
      window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(max-width: 767px)').matches;
    if (doc.startViewTransition && !reduceMotion && touchScreen) {
      root.classList.add('theme-fade');
      const transition = doc.startViewTransition(apply);
      // A quick second tap skips this transition; that is expected, not an error.
      transition.ready.catch(() => undefined);
      transition.finished.catch(() => undefined).finally(() => root.classList.remove('theme-fade'));
      return;
    }
    if (doc.startViewTransition && !reduceMotion) {
      const point = origin as { clientX?: number; clientY?: number } | undefined;
      const x = typeof point?.clientX === 'number' && point.clientX > 0 ? point.clientX : window.innerWidth - 40;
      const y = typeof point?.clientY === 'number' && point.clientY > 0 ? point.clientY : 36;
      const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
      root.classList.add('theme-reveal');
      const transition = doc.startViewTransition(apply);
      transition.ready
        .then(() => {
          root.animate(
            { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
            { duration: 700, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' },
          );
        })
        .catch(() => undefined);
      // "finished" always settles (even when a quick second click skips this transition).
      transition.finished.catch(() => undefined).finally(() => root.classList.remove('theme-reveal'));
      return;
    }

    // Fallback (older browsers): a short cross-fade of colors.
    root.classList.add('theme-switching');
    window.setTimeout(() => root.classList.remove('theme-switching'), 450);
    apply();
  }, []);

  const setTextSize = useCallback((size: TextSize) => {
    setTextSizeState(size);
  }, []);

  const value = useMemo(
    () => ({ theme, toggleTheme, textSize, setTextSize }),
    [theme, toggleTheme, textSize, setTextSize],
  );

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}
