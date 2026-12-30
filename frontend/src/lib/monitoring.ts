import { afterFirstPaint } from './afterFirstPaint';

// Error monitoring with Sentry, only when VITE_SENTRY_DSN is set at build time. Without it nothing
// is downloaded or sent. With it, Sentry's code loads after the page has painted, so it never slows
// the first screen, and only errors are reported: no performance tracing, no session replay, and no
// personal data (message text, typed input and console output are left out).

const DSN = (import.meta.env.VITE_SENTRY_DSN as string | undefined)?.trim();

type SentryModule = typeof import('@sentry/react');
let sentry: SentryModule | null = null;
// Errors from before Sentry finished loading are sent once it is ready.
const early: { error: unknown; where?: string }[] = [];

export function startMonitoring() {
  if (!DSN) return;
  afterFirstPaint(() => {
    import('@sentry/react')
      .then((module) => {
        module.init({
          dsn: DSN,
          environment: import.meta.env.MODE,
          tracesSampleRate: 0,
          // Console output and typed text can contain parts of messages.
          beforeBreadcrumb: (crumb) => (crumb.category === 'console' || crumb.category === 'ui.input' ? null : crumb),
          beforeSend(event) {
            delete event.user;
            if (event.request) delete event.request.cookies;
            return event;
          },
        });
        sentry = module;
        for (const { error, where } of early.splice(0)) report(module, error, where);
      })
      .catch(() => {
        // Blocked (for example by an ad blocker) or offline: the app works the same without it.
      });
  }, 1000);
}

function report(module: SentryModule, error: unknown, where?: string) {
  module.captureException(error, where ? { tags: { where } } : undefined);
}

/** Reports an unexpected error (for example from the error screen). Does nothing when monitoring is off. */
export function reportError(error: unknown, where?: string) {
  if (!DSN) return;
  if (sentry) report(sentry, error, where);
  else if (early.length < 10) early.push({ error, where });
}
