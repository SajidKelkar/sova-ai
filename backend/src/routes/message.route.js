import express from "express";
import { getMessage, sendMessage } from "../controllers/message.controllers.js";
import userAuthMiddleware from "../middlewares/userAuthMiddleware.js";
import authenticatedRateLimiter from "../middlewares/authenticatedRateLimiter.js";
import messageRateLimiter from "../middlewares/messageRateLimiter.js";
import tokenUsageMiddleware from "../middlewares/tokenUsageMiddleware.js";
import loadUserMiddleware from "../middlewares/loadUserMiddleware.js";
import sendPrefetch from "../middlewares/sendPrefetch.js";

const messageRouter = express.Router();

// Records how long each check takes before the AI starts (sent back in the stream's first event as
// serverMs and steps), so slow steps can be found on the live server. Times only, no data.
const timed = (name, middleware) => (req, res, next) => {
    const started = Date.now();
    return middleware(req, res, (error) => {
        (req.timings ||= {})[name] = Date.now() - started;
        next(error);
    });
};

messageRouter.use((req, _res, next) => {
    req.receivedAt = Date.now();
    next();
});
messageRouter.use(timed("auth", userAuthMiddleware));
// Messages may carry attached images and documents (see utils/attachments.js). Read only after the
// sign-in check above; every other route keeps the app's small body limit.
messageRouter.use(express.json({ limit: "12mb" }));
// For sending: starts the independent checks below at the same time (see sendPrefetch).
messageRouter.use(sendPrefetch);
messageRouter.use(timed("rateLimit", authenticatedRateLimiter));

const sendChecks = [
    timed("messageLimit", messageRateLimiter),
    timed("user", loadUserMiddleware),
    timed("usage", tokenUsageMiddleware)
];

messageRouter.get("/:chatId", loadUserMiddleware, getMessage);
messageRouter.post("/", ...sendChecks, sendMessage);
messageRouter.post("/:chatId", ...sendChecks, sendMessage);

export default messageRouter;
