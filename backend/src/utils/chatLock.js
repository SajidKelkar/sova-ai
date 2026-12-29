import { randomUUID } from "node:crypto";
import { redisClient } from "../config/redis.js";

// Used when Redis is unavailable. The lock only protects against double submits, so the
// request is allowed through instead of being rejected.
const LOCK_UNAVAILABLE = "lock-unavailable";

// Returns a token when the lock is acquired, or null when somebody else holds it.
export const acquireLock = async (key, ttlSeconds) => {
    const token = randomUUID();

    try {
        const result = await redisClient.set(key, token, {
            condition: "NX",
            expiration: { type: "EX", value: ttlSeconds }
        });
        return result === "OK" ? token : null;
    } catch (error) {
        console.error("Lock acquire failed:", error);
        return LOCK_UNAVAILABLE;
    }
};

export const releaseLock = async (key, token) => {
    if (!token || token === LOCK_UNAVAILABLE) {
        return;
    }

    try {
        // Check and delete in one step inside Redis: a separate GET then DEL could delete a lock that
        // expired and was taken by another request in between.
        await redisClient.eval(
            "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
            { keys: [key], arguments: [token] }
        );
    } catch (error) {
        console.error("Lock release failed:", error);
    }
};
