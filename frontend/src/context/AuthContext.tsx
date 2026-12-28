import {
  createContext,
  useContext,
  useState,
  useCallback,
  useRef,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { getProfile, normalizeProfile, type UserProfile } from '@/api/auth';
import { ApiError, isAuthError } from '@/api/client';

// 'checking' is the state before the first session check finishes, so the UI does not
// flash the logged-out screen for a returning user.
type AuthStatus = 'checking' | 'authenticated' | 'unauthenticated';

interface AuthContextValue {
  user: UserProfile | null;
  status: AuthStatus;
  isAuthenticated: boolean;
  authError: string | null;
  checkAuth: () => Promise<boolean>;
  /**
   * Finishes a sign-in from the server's reply. Uses the profile in the reply when there is one
   * (no extra request); otherwise asks the server, as before.
   */
  completeSignIn: (reply?: { profile?: UserProfile } | null) => Promise<boolean>;
  /** Quietly re-reads the profile (for example the usage meter). Never changes login state. */
  refreshUser: () => Promise<void>;
  setUser: Dispatch<SetStateAction<UserProfile | null>>;
  logoutFrontend: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

// The free-tier backend can take a while to wake up. Retry temporary failures a couple of
// times so a returning user is not shown as logged out just because the server was asleep.
const MAX_SESSION_CHECK_RETRIES = 2;

function isTemporaryFailure(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 0 || err.status >= 500);
}

function wait(ms: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

// Remembers on this device whether someone was signed in. Visitors without it are shown as guests
// straight away (Log in / Sign up appear instantly) while the session check runs in the background,
// instead of waiting for the server, which can take a while to wake up.
const SESSION_HINT_KEY = 'sova-signed-in';

// '1' = signed in last time. Everyone else (new visitors, people who signed out, people who only
// changed the theme) sees Log in / Sign up at once. Other saved settings say nothing about a session.
function hasSessionHint(): boolean {
  try {
    return localStorage.getItem(SESSION_HINT_KEY) === '1';
  } catch {
    return false; // Storage blocked: show the guest screen; the background check still signs them in.
  }
}

// Even someone who was signed in last time waits at most this long for the server. After that they
// see Log in / Sign up, and the check, still running, switches them to signed in when it answers.
// The free server can take 30-60 s to wake up, which is far too long to show nothing.
const MAX_CHECKING_MS = 2000;

function setSessionHint(signedIn: boolean) {
  try {
    localStorage.setItem(SESSION_HINT_KEY, signedIn ? '1' : '0');
  } catch {
    // Ignore: the hint only makes the first screen faster.
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [status, setStatus] = useState<AuthStatus>(() => (hasSessionHint() ? 'checking' : 'unauthenticated'));
  // Only the newest check may change the state. A check started on page load (before signing in)
  // must not undo a later sign-in when its answer arrives late.
  const latestCheck = useRef(0);
  const [authError, setAuthError] = useState<string | null>(null);

  const checkAuth = useCallback(async () => {
    const checkId = ++latestCheck.current;
    const isLatest = () => checkId === latestCheck.current;
    // A guest (no hint) is not told about a failed background check: they were never signed in.
    const expectSession = hasSessionHint();
    const stopWaiting = window.setTimeout(() => {
      if (isLatest()) setStatus((current) => (current === 'checking' ? 'unauthenticated' : current));
    }, MAX_CHECKING_MS);
    try {
      for (let attempt = 0; ; attempt += 1) {
        try {
          const data = await getProfile();
          const profile = normalizeProfile(data);
          const signedIn = Boolean(profile && (profile._id || profile.id || profile.email));
          if (!isLatest()) return signedIn;
          setSessionHint(signedIn);
          setUser(signedIn ? profile : null);
          setStatus(signedIn ? 'authenticated' : 'unauthenticated');
          setAuthError(null);
          return signedIn;
        } catch (err) {
          if (attempt < MAX_SESSION_CHECK_RETRIES && isTemporaryFailure(err) && isLatest()) {
            await wait(1500 * (attempt + 1));
            continue;
          }
          if (!isLatest()) return false;
          // Only a definite "not signed in" clears the hint; a sleeping server does not.
          if (isAuthError(err)) setSessionHint(false);
          setUser(null);
          setStatus('unauthenticated');
          setAuthError(
            isAuthError(err) || !expectSession
              ? null
              : err instanceof Error
                ? err.message
                : 'Unable to verify your session. Please try again.',
          );
          return false;
        }
      }
    } finally {
      window.clearTimeout(stopWaiting);
    }
  }, []);
  const refreshUser = useCallback(async () => {
    const checkAtStart = latestCheck.current;
    try {
      const profile = normalizeProfile(await getProfile());
      // A sign-in, sign-out or session check that happened meanwhile is newer: keep its result.
      if (checkAtStart !== latestCheck.current) return;
      // Only update a user who is still signed in. If they logged out while this request was
      // running, `prev` is null and nothing is restored.
      // A removed age is left out of the reply, so it is copied over explicitly.
      setUser((prev) => (prev && profile ? { ...prev, ...profile, age: profile.age } : prev));
    } catch {
      // Not important enough to bother the user with an error.
    }
  }, []);

  const completeSignIn = useCallback(
    async (reply?: { profile?: UserProfile } | null) => {
      const profile = reply?.profile ? normalizeProfile(reply.profile) : null;
      if (!profile || !(profile._id || profile.id || profile.email)) return checkAuth();
      latestCheck.current += 1; // Any check still running is older than this sign-in.
      setSessionHint(true);
      setUser(profile);
      setStatus('authenticated');
      setAuthError(null);
      return true;
    },
    [checkAuth],
  );

  const logoutFrontend = useCallback(() => {
    latestCheck.current += 1;
    setSessionHint(false);
    setUser(null);
    setStatus('unauthenticated');
    setAuthError(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{ user, status, isAuthenticated: status === 'authenticated', authError, checkAuth, completeSignIn, refreshUser, setUser, logoutFrontend }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
