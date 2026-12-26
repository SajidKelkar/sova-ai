import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";

// Access tokens are short lived, but a session is renewed while the user is active
// (see userAuthMiddleware) so people are not logged out in the middle of a chat.
export const TOKEN_TTL_SECONDS = 60 * 60;
export const RENEW_WINDOW_SECONDS = 20 * 60;
export const SESSION_MAX_SECONDS = 7 * 24 * 60 * 60;

const isProduction = process.env.NODE_ENV === "production";

export const cookieOption = {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    maxAge: TOKEN_TTL_SECONDS * 1000
};

export const clearCookieOption = {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax"
};

// Redis key holding the time (in seconds) when the user's other sessions were ended (password
// change or "sign out of all other devices"). Sessions that started earlier are refused.
export const sessionsResetKey = (userId) => `sessions-reset:${userId}`;

export const createToken = (email, id, sessionStart = Math.floor(Date.now() / 1000)) => {
    if (!process.env.JWT_SECRET) {
        throw new Error("JWT secret key is missing");
    }
    return jwt.sign(
        // jti makes every token unique, so two sign-ins in the same second never share a token
        // (logging out on one device must not log out the other).
        { email, id, sst: sessionStart, jti: randomUUID() },
        process.env.JWT_SECRET,
        { expiresIn: TOKEN_TTL_SECONDS }
    );
};
