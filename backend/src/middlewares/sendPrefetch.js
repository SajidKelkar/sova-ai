import User from "../models/user.model.js";
import { redisClient } from "../config/redis.js";
import { hitRateLimit } from "../utils/rateLimit.js";

// Sending a message runs several checks one after another (rate limits, loading the user, the usage
// counter). Each one is a round trip to Redis or MongoDB. This starts the independent ones at the same
// time, right after the session is verified, so the checks that follow only pick up the answers.
// Every check still decides exactly as before; only the waiting overlaps.
//
// The results are stored "settled" ({ value } or { error }), so a check that never runs (because an
// earlier one refused the request) cannot cause an unhandled promise rejection.
const settle = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));

export const tokenUsageKey = (userId) => `token-usage:${userId}`;

const sendPrefetch = (req, _res, next) => {
    if (req.method === "POST" && req.userId) {
        const usageKey = tokenUsageKey(req.userId);
        req.prefetched = {
            messageLimit: settle(hitRateLimit(`rate-limit:message:${req.userId}`, 60)),
            user: settle(User.findById(req.userId).select("-password")),
            usage: settle(redisClient.multi().get(usageKey).ttl(usageKey).exec())
        };
    }
    next();
};

/** The answer of a prefetched check, or null if it was not prefetched. Rethrows its error. */
export const takePrefetched = async (req, name) => {
    const pending = req.prefetched?.[name];
    if (!pending) return null;
    const { value, error } = await pending;
    if (error) throw error;
    return { value };
};

export default sendPrefetch;
