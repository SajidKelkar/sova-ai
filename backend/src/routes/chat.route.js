import express from "express";
import userAuthMiddleware from "../middlewares/userAuthMiddleware.js";
import { getRecentChats, deleteChat, deleteAllChats } from "../controllers/chat.controllers.js";
import authenticatedRateLimiter from "../middlewares/authenticatedRateLimiter.js";
import loadUserMiddleware from "../middlewares/loadUserMiddleware.js";

// Chats are created by sending their first message (POST /api/message) and read through
// GET /api/message/:chatId, so this router only lists and deletes them.
const chatRouter = express.Router();

chatRouter.use(userAuthMiddleware);
chatRouter.use(authenticatedRateLimiter);
chatRouter.use(loadUserMiddleware);

chatRouter.get("/getRecentChats", getRecentChats);
chatRouter.delete("/", deleteAllChats);
chatRouter.delete("/:chatId", deleteChat);

export default chatRouter;
