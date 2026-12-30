// Error monitoring with Sentry, only when SENTRY_DSN is set (without it nothing is loaded or sent).
// Only errors are reported: no performance tracing (it would use up the free plan) and no personal
// data. Request bodies (chat messages, passwords), cookies and sign-in headers are removed before an
// event leaves the server.

let sentry = null;

const scrub = (event) => {
    if (event.request) {
        delete event.request.data;
        delete event.request.cookies;
        delete event.request.query_string;
        if (event.request.headers) {
            for (const name of Object.keys(event.request.headers)) {
                if (/^(cookie|authorization|x-csrf-token)$/i.test(name)) delete event.request.headers[name];
            }
        }
    }
    delete event.user;
    return event;
};

export const initMonitoring = async () => {
    const dsn = process.env.SENTRY_DSN?.trim();
    if (!dsn) return false;
    try {
        sentry = await import("@sentry/node");
        sentry.init({
            dsn,
            environment: process.env.NODE_ENV || "development",
            sendDefaultPii: false,
            tracesSampleRate: 0,
            beforeSend: scrub,
            // Console output can contain parts of messages, so it is not attached to reports.
            beforeBreadcrumb: (crumb) => (crumb.category === "console" ? null : crumb)
        });
        return true;
    } catch (error) {
        sentry = null;
        console.error("Error monitoring could not start:", error);
        return false;
    }
};

/** Reports an unexpected error. Does nothing when monitoring is off. */
export const reportError = (error, where) => {
    if (!sentry) return;
    try {
        sentry.captureException(error, where ? { tags: { where } } : undefined);
    } catch {
        // Monitoring must never break a request.
    }
};

/** Waits (briefly) until queued reports are sent, before the process exits. */
export const flushMonitoring = async (timeoutMs = 2000) => {
    if (!sentry) return;
    try {
        await sentry.flush(timeoutMs);
    } catch {
        // Exiting anyway.
    }
};

// Exported for the tests.
export const scrubEvent = scrub;
