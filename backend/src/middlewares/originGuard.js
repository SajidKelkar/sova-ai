// Cross-site request forgery guard.
// The session cookie must be SameSite=None (the frontend and API are on different sites), so the
// browser also sends it when another website makes a request here. CORS only hides the response;
// the request itself still runs. So any request that changes something must come from one of our
// own frontends. Browsers always send an Origin header on such requests; tools without one
// (curl, server-to-server) have no victim's cookie to abuse and are let through.
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Outside production, any localhost port counts as our frontend (the dev server may move ports).
const LOCALHOST = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export const createOriginGuard = (allowedOrigins, { allowAnyLocalhost = false } = {}) => (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) {
        return next();
    }
    const origin = req.get("origin");
    if (origin === undefined) {
        return next();
    }
    const normalized = origin.trim().replace(/\/+$/, "");
    if (!allowedOrigins.includes(normalized) && !(allowAnyLocalhost && LOCALHOST.test(normalized))) {
        return res.status(403).json({
            message: "This request was blocked because it did not come from Sova."
        });
    }
    next();
};