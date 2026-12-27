import express from "express";
import {signup, login, logout, profile, stats, updateProfile, changePassword, logoutOtherDevices, googleSignIn, linkGoogle, unlinkGoogle, reauthWithGoogle, setPassword, deleteAccount} from "../controllers/user.controllers.js";
import userAuthMiddleware from "../middlewares/userAuthMiddleware.js";
import authenticatedRateLimiter from "../middlewares/authenticatedRateLimiter.js";
import unauthenticatedRateLimiter from "../middlewares/unauthenticatedRateLimiter.js";
import loadUserMiddleware from "../middlewares/loadUserMiddleware.js";

const userRouter = express.Router();


userRouter.post("/signup", unauthenticatedRateLimiter, signup);
userRouter.post("/login", unauthenticatedRateLimiter, login);
userRouter.post("/google", unauthenticatedRateLimiter, googleSignIn);
userRouter.post("/logout", userAuthMiddleware, authenticatedRateLimiter, logout);
userRouter.get("/profile", userAuthMiddleware, authenticatedRateLimiter, loadUserMiddleware, profile);
userRouter.patch("/profile", userAuthMiddleware, authenticatedRateLimiter, loadUserMiddleware, updateProfile);
userRouter.get("/stats", userAuthMiddleware, authenticatedRateLimiter, stats);
userRouter.post("/change-password", userAuthMiddleware, authenticatedRateLimiter, changePassword);
userRouter.post("/logout-others", userAuthMiddleware, authenticatedRateLimiter, logoutOtherDevices);
userRouter.post("/google/link", userAuthMiddleware, authenticatedRateLimiter, loadUserMiddleware, linkGoogle);
userRouter.post("/google/unlink", userAuthMiddleware, authenticatedRateLimiter, loadUserMiddleware, unlinkGoogle);
userRouter.post("/google/reauth", userAuthMiddleware, authenticatedRateLimiter, loadUserMiddleware, reauthWithGoogle);
userRouter.post("/set-password", userAuthMiddleware, authenticatedRateLimiter, setPassword);
userRouter.post("/delete", userAuthMiddleware, authenticatedRateLimiter, loadUserMiddleware, deleteAccount);


export default userRouter;