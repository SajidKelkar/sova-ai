import jwt from "jsonwebtoken";
import { redisClient } from "../config/redis.js";
import {
    cookieOption,
    createToken,
    sessionsResetKey,
    RENEW_WINDOW_SECONDS,
    SESSION_MAX_SECONDS
} from "../utils/authToken.js";

const userAuthMiddleware = async (req,res,next) => {
    try{
        const token = req.cookies?.token;

        if(!token){
            return res.status(401).json({
                message: "You need to login first"
            })
        }

        let payload;
        try{
            payload = jwt.verify(token,process.env.JWT_SECRET);
        }catch(err){
            return res.status(401).json({
                message: "token not valid"
            })
        }

        // Both lookups go out together (the Redis client pipelines them).
        const [blockedToken, sessionsResetAt] = await Promise.all([
            redisClient.get(`blocklist:${token}`),
            redisClient.get(sessionsResetKey(payload.id))
        ]);

        if (blockedToken) {
            return res.status(401).json({
                message: "Please login again"
            });
        }

        // After a password change or "sign out of all other devices", older sessions are refused.
        const tokenSessionStart = Number.isFinite(payload.sst) ? payload.sst : payload.iat;
        if (sessionsResetAt && !(tokenSessionStart >= Number(sessionsResetAt))) {
            return res.status(401).json({
                message: "You were signed out on this device. Please log in again."
            });
        }

        req.userId = payload.id;
        req.token = token;
        req.tokenPayload = payload;

        // Sliding session: renew the cookie shortly before it expires, up to a hard cap.
        try {
            const now = Math.floor(Date.now() / 1000);
            const sessionStart = Number.isFinite(payload.sst) ? payload.sst : payload.iat;
            if (
                payload.exp - now < RENEW_WINDOW_SECONDS &&
                Number.isFinite(sessionStart) &&
                now - sessionStart < SESSION_MAX_SECONDS
            ) {
                res.cookie("token", createToken(payload.email, payload.id, sessionStart), cookieOption);
            }
        } catch (renewError) {
            console.error("Session renewal failed:", renewError);
        }

        next();
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "internal server error"
        })
    }
}

export default userAuthMiddleware;
