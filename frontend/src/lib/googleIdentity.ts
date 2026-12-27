// "Sign in with Google" (Google Identity Services). Google's script is loaded only when a sign-in
// button is about to be shown, so it never slows down the home page.

// The OAuth client ID is public: Google shows it on every sign-in page.
export const GOOGLE_CLIENT_ID =
  import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() ||
  '146044650888-cqomdfv7lli1v6vc06pgqp0v8i03pt99.apps.googleusercontent.com';

const SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const LOAD_TIMEOUT_MS = 10_000;

interface CredentialResponse {
  credential?: string;
}

export interface GoogleButtonOptions {
  theme: 'outline' | 'filled_black';
  text: 'signin_with' | 'signup_with' | 'continue_with';
  width: number;
}

interface GoogleAccountsId {
  initialize(config: {
    client_id: string;
    callback: (response: CredentialResponse) => void;
    ux_mode?: 'popup' | 'redirect';
    auto_select?: boolean;
    cancel_on_tap_outside?: boolean;
    itp_support?: boolean;
  }): void;
  renderButton(
    parent: HTMLElement,
    options: GoogleButtonOptions & { type: 'standard'; size: 'large'; shape: 'pill'; logo_alignment: 'left' },
  ): void;
  disableAutoSelect(): void;
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleAccountsId } };
  }
}

let loading: Promise<GoogleAccountsId> | null = null;
let initialized = false;
// The button that was clicked last decides what happens with Google's answer.
let currentHandler: ((credential: string) => void) | null = null;

function loadScript(): Promise<GoogleAccountsId> {
  if (window.google?.accounts?.id) return Promise.resolve(window.google.accounts.id);
  if (loading) return loading;
  loading = new Promise<GoogleAccountsId>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.defer = true;
    const timer = window.setTimeout(() => reject(new Error('Google sign-in took too long to load.')), LOAD_TIMEOUT_MS);
    script.onload = () => {
      window.clearTimeout(timer);
      const api = window.google?.accounts?.id;
      if (api) resolve(api);
      else reject(new Error('Google sign-in is not available.'));
    };
    script.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error('Google sign-in is blocked or unavailable.'));
    };
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    loading = null; // Try again next time.
    throw error;
  });
  return loading;
}

/**
 * Starts downloading Google's script in the background (guests only, once the page is idle or when
 * Log in / Sign up is hovered), so the button is ready the moment a dialog opens.
 */
export function preloadGoogleSignIn() {
  loadScript().catch(() => undefined);
}

/** Shows Google's own button inside `parent`. Its credential goes to `onCredential`. */
export async function renderGoogleButton(
  parent: HTMLElement,
  options: GoogleButtonOptions,
  onCredential: (credential: string) => void,
  isCancelled: () => boolean = () => false,
): Promise<void> {
  const api = await loadScript();
  // The button was removed (or redrawn for a new theme) while Google's script was loading.
  if (isCancelled()) return;
  if (!initialized) {
    api.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: (response) => {
        if (response.credential) currentHandler?.(response.credential);
      },
      ux_mode: 'popup',
      auto_select: false,
      cancel_on_tap_outside: true,
      itp_support: true,
    });
    initialized = true;
  }
  currentHandler = onCredential;
  parent.replaceChildren();
  api.renderButton(parent, {
    ...options,
    width: Math.max(200, Math.min(400, Math.round(options.width))),
    type: 'standard',
    size: 'large',
    shape: 'pill',
    logo_alignment: 'left',
  });
}

/** Stops the button from being "claimed" by a previous screen. */
export function releaseGoogleHandler(handler: (credential: string) => void) {
  if (currentHandler === handler) currentHandler = null;
}

/** After logging out, Google must not sign the person back in automatically. */
export function forgetGoogleSession() {
  try {
    window.google?.accounts?.id?.disableAutoSelect();
  } catch {
    // Ignore: only matters if Google's script is loaded.
  }
}
