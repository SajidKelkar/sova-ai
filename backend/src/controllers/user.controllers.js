import User from "../models/user.model.js";
import Chat from "../models/chat.model.js";
import Message from "../models/message.model.js"
import mongoose from "mongoose";
import bcrypt from "bcrypt";
import { signupSchema, loginSchema, updateProfileSchema, changePasswordSchema, googleCredentialSchema, setPasswordSchema } from "../validators/user.Validator.js";
import { googleVerifier, GoogleTokenError, nameFromGoogle } from "../utils/googleAuth.js";
import { redisClient } from "../config/redis.js";
import { createToken, cookieOption, clearCookieOption, SESSION_MAX_SECONDS, sessionsResetKey } from "../utils/authToken.js";
import { hitRateLimit } from "../utils/rateLimit.js";
import { resetUsageIfNeeded } from "../utils/userUsage.js";

// Compared against when an email is unknown, so "no such user" and "wrong password"
// take about the same time and cannot be told apart by timing.
const dummyPasswordHash = bcrypt.hash("sova-timing-equaliser", 12);

const blockCurrentToken = async (req) => {
    if(!req.token || !req.tokenPayload){
        return;
    }

    const remainingTime = req.tokenPayload.exp - Math.floor(Date.now() / 1000);

    if (remainingTime > 0) {
        await redisClient.set(
            `blocklist:${req.token}`,
            "blocked",
            {EX: remainingTime}
        );
    }
};

export const signup = async (req,res) =>{
    try{
        const validation = signupSchema.safeParse(req.body);

        if(!validation.success){
            return res.status(400).json({
                message: validation.error.issues[0].message
            });
        };

        const {name,age,email,password} = validation.data;

        const isRegistered = await User.findOne({email});

        if(isRegistered){
            return res.status(409).json({
                message: "Email id already exists"
            });
        }

        const hashedPassword = await bcrypt.hash(password,12);

        const createUser = await User.create({
            name,
            age,
            email,
            password:hashedPassword
        });

        const token = createToken(email,createUser._id);

        res.cookie("token",token,cookieOption);

        res.status(201).json({
            message: "User Created Successfully",
            name,
            age,
            email,
            profile: toProfile(createUser, true)
        })
    }catch(err){
        // Two simultaneous signups with the same email can both pass the check above.
        if (err?.code === 11000) {
            return res.status(409).json({
                message: "Email id already exists"
            });
        }

        console.log(err);
        res.status(500).json({
            message: "Internal Server Error"
        })
    }
};

export const login = async (req,res) =>{ 
    try{
        const validation = loginSchema.safeParse(req.body);

        if(!validation.success){
            return res.status(400).json({
                message: validation.error.issues[0].message
            })
        }

        const {email,password} = validation.data;

        // Per account as well as per IP: someone guessing a password from many addresses still
        // gets only LOGIN_ATTEMPTS tries per account every 15 minutes.
        const loginAttemptsKey = `rate-limit:login:${email.toLowerCase()}`;
        const attempts = await hitRateLimit(loginAttemptsKey, LOGIN_WINDOW_SECONDS);
        if (attempts.count > LOGIN_ATTEMPTS) {
            res.set("Retry-After", String(attempts.retryAfter));
            return res.status(429).json({
                message: `Too many sign-in attempts. Try again in ${Math.max(1, Math.ceil(attempts.retryAfter / 60))} minutes.`
            });
        }

        const userExists = await User.findOne({email});

        if(!userExists){
            await bcrypt.compare(password, await dummyPasswordHash);
            return res.status(401).json({
                message: "Invalid credentials"
            })
        }

        // Accounts made with Google have no password (yet). Same timing as a wrong password.
        if(!userExists.password){
            await bcrypt.compare(password, await dummyPasswordHash);
            return res.status(401).json({
                message: "This account uses Google sign-in. Continue with Google instead."
            })
        }

        const isMatch = await bcrypt.compare(password,userExists.password);

        if(!isMatch){
            return res.status(401).json({
                message: "Invalid credentials"
            })
        }

        const token = createToken(email,userExists._id);

        res.cookie("token",token,cookieOption);
        // A successful sign-in clears the failed attempts.
        redisClient.del(loginAttemptsKey).catch(() => {});

        res.status(200).json({
            message: "user logged in successfully",
            name: userExists.name,
            age: userExists.age,
            email: userExists.email,
            usage: userExists.usage,
            profile: toProfile(await resetUsageIfNeeded(userExists), true)
        });
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "Internal server error"
        });
    }
};

export const logout = async (req,res) =>{
    // Block the token in Redis, but always clear the cookie so logging out never fails
    // just because Redis had a hiccup.
    try{
        await blockCurrentToken(req);
    }
    catch(err){
        console.error("Token blocklist failed during logout:", err);
    }

    res.clearCookie("token", clearCookieOption);

    res.status(200).json({
        message: "User Logged out successfully"
    })
};

// What the app may see about a user. Never includes the password hash (only whether one is set).
const toProfile = (user, hasPassword) => ({
    hasPassword,
    name:  user.name,
    age:   user.age,
    email: user.email,
    usage: user.usage,
    createdAt: user.createdAt,
    avatarUrl: user.avatarUrl || null,
    googleConnected: Boolean(user.googleId),
    preferences: {
        nickname: user.preferences?.nickname || null,
        about: user.preferences?.about || null,
        replyStyle: user.preferences?.replyStyle || "balanced"
    }
});

// The loaded user never carries the password hash, so whether one is set is looked up separately.
const profileFor = async (user) =>
    toProfile(user, Boolean(await User.exists({ _id: user._id, password: { $type: "string" } })));

export const profile = async (req,res) =>{
    try{
        res.status(200).json(await profileFor(req.user))
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "Internal server error"
        })
    }
};

// Counts for the account menu. Fetched only when the menu opens, not on every request.
export const stats = async (req,res) =>{
    try{
        const [chatCount, messageCount] = await Promise.all([
            Chat.countDocuments({ userId: req.userId }),
            Message.countDocuments({ userId: req.userId, role: "user" })
        ]);
        res.status(200).json({ chatCount, messageCount });
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "Internal server error"
        })
    }
};

export const updateProfile = async (req,res) =>{
    try{
        const validation = updateProfileSchema.safeParse(req.body);
        if(!validation.success){
            return res.status(400).json({
                message: validation.error.issues[0].message
            });
        }
        const { name, age, nickname, about, replyStyle } = validation.data;
        const set = {};
        const unset = {};
        const apply = (path, value) => {
            if (value === null) unset[path] = 1;
            else if (value !== undefined) set[path] = value;
        };
        apply("name", name);
        apply("age", age);
        apply("preferences.nickname", nickname);
        apply("preferences.about", about);
        apply("preferences.replyStyle", replyStyle);

        const update = {};
        if (Object.keys(set).length) update.$set = set;
        if (Object.keys(unset).length) update.$unset = unset;

        const updatedUser = await User.findByIdAndUpdate(req.user._id, update, {
            returnDocument: "after",
            runValidators: true
        }).select("-password");
        if(!updatedUser){
            return res.status(404).json({
                message: "User doesn't exist"
            });
        }
        res.status(200).json(await profileFor(updatedUser));
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "Internal server error"
        })
    }
};

// Ends every other session of this user: sessions that started before now are refused (see
// userAuthMiddleware). This device gets a fresh session so it stays signed in.
const endOtherSessions = async (req, res, email) => {
    const now = Math.floor(Date.now() / 1000);
    await redisClient.set(sessionsResetKey(req.userId), String(now), { EX: SESSION_MAX_SECONDS });
    res.cookie("token", createToken(email, req.userId, now), cookieOption);
    try {
        await blockCurrentToken(req);
    } catch (blockError) {
        console.error("Blocking the previous token failed:", blockError);
    }
};

export const logoutOtherDevices = async (req,res) =>{
    try{
        await endOtherSessions(req, res, req.tokenPayload.email);
        res.status(200).json({
            message: "Signed out of all other devices"
        });
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "Internal server error"
        })
    }
};

// Wrong current passwords allowed per user before a pause, so a stolen session cannot be used
// to guess the password.
const PASSWORD_ATTEMPTS = 5;
const LOGIN_ATTEMPTS = 10;
const LOGIN_WINDOW_SECONDS = 15 * 60;
const PASSWORD_WINDOW_SECONDS = 15 * 60;

export const changePassword = async (req,res) =>{
    try{
        const validation = changePasswordSchema.safeParse(req.body);
        if(!validation.success){
            return res.status(400).json({
                message: validation.error.issues[0].message
            });
        }
        const { currentPassword, newPassword } = validation.data;

        const attemptsKey = `rate-limit:password:${req.userId}`;
        const { count, retryAfter } = await hitRateLimit(attemptsKey, PASSWORD_WINDOW_SECONDS);
        if (count > PASSWORD_ATTEMPTS) {
            res.set("Retry-After", String(retryAfter));
            return res.status(429).json({
                message: `Too many attempts. Try again in ${Math.max(1, Math.ceil(retryAfter / 60))} minutes.`
            });
        }

        const user = await User.findById(req.userId);
        if(!user){
            return res.status(404).json({
                message: "User doesn't exist"
            });
        }
        if(!user.password){
            return res.status(400).json({
                message: "Your account does not have a password yet. Set one instead."
            });
        }
        // 400, not 401: the session is fine, only the typed password is wrong.
        const isMatch = await bcrypt.compare(currentPassword, user.password);
        if(!isMatch){
            return res.status(400).json({
                message: "Your current password is incorrect"
            });
        }

        const hashedPassword = await bcrypt.hash(newPassword, 12);
        // Other devices are signed out first. If that fails, the request fails and the password
        // stays unchanged, so the app never says "other devices were signed out" when they were not.
        // This device already has its fresh session cookie at that point.
        await endOtherSessions(req, res, user.email);
        await User.updateOne({ _id: user._id }, { $set: { password: hashedPassword } });
        try {
            await redisClient.del(attemptsKey);
        } catch (cleanupError) {
            console.error("Resetting password attempts failed:", cleanupError);
        }
        res.status(200).json({
            message: "Password changed"
        });
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "Internal server error"
        })
    }
};

// ---------------------------------------------------------------- Sign in with Google
// The browser gets a signed ID token from Google; googleVerifier checks it. Accounts are matched by
// Google's permanent account id. An existing account with the same email is NOT linked
// automatically: Sova never verified emails at signup, so someone could have registered your Gmail
// address with their own password first. Linking happens only from Settings, while signed in.
const ACCOUNT_EXISTS_MESSAGE =
    "An account with this email already exists. Log in with your password, then connect Google in Settings > Security.";

const readGoogleIdentity = async (req, res) => {
    const validation = googleCredentialSchema.safeParse(req.body);
    if(!validation.success){
        res.status(400).json({ message: validation.error.issues[0].message });
        return null;
    }
    try {
        return await googleVerifier.verify(validation.data.credential);
    } catch (err) {
        if (err instanceof GoogleTokenError) {
            res.status(401).json({ message: err.message });
            return null;
        }
        throw err;
    }
};

export const googleSignIn = async (req,res) =>{
    try{
        const identity = await readGoogleIdentity(req, res);
        if (!identity) return;

        let user = await User.findOne({ googleId: identity.googleId });
        if (!user) {
            const sameEmail = await User.findOne({ email: identity.email });
            // The same Google account may have been created a moment ago by a sign-in running at the
            // same time (after our lookup above). Any other account with this email is someone else's.
            if (sameEmail && sameEmail.googleId === identity.googleId) {
                user = sameEmail;
            } else if (sameEmail) {
                return res.status(409).json({ message: ACCOUNT_EXISTS_MESSAGE, code: "ACCOUNT_EXISTS" });
            }
        }
        if (!user) {
            try {
                user = await User.create({
                    name: nameFromGoogle(identity.name, identity.email),
                    email: identity.email,
                    googleId: identity.googleId,
                    avatarUrl: identity.avatarUrl
                });
            } catch (err) {
                if (err?.code !== 11000) throw err;
                // A second sign-in arrived at the same moment and created the account first,
                // or someone signed up with this email in between.
                user = await User.findOne({ googleId: identity.googleId });
                if (!user) {
                    return res.status(409).json({ message: ACCOUNT_EXISTS_MESSAGE, code: "ACCOUNT_EXISTS" });
                }
            }
        }

        res.cookie("token", createToken(user.email, user._id), cookieOption);
        res.status(200).json({
            message: "Signed in with Google",
            name: user.name,
            email: user.email,
            profile: toProfile(await resetUsageIfNeeded(user), Boolean(user.password))
        });
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "Internal server error"
        })
    }
};

// Settings > Security: connect the Google account that uses the same email as this account.
export const linkGoogle = async (req,res) =>{
    try{
        const identity = await readGoogleIdentity(req, res);
        if (!identity) return;
        if (req.user.googleId === identity.googleId) {
            return res.status(200).json(await profileFor(req.user));
        }
        if (req.user.googleId) {
            return res.status(409).json({ message: "Disconnect the current Google account first." });
        }
        if (identity.email !== req.user.email) {
            return res.status(400).json({ message: `Choose the Google account that uses ${req.user.email}.` });
        }
        if (await User.exists({ googleId: identity.googleId, _id: { $ne: req.user._id } })) {
            return res.status(409).json({ message: "This Google account is already used by another Sova account." });
        }
        const set = { googleId: identity.googleId };
        if (!req.user.avatarUrl && identity.avatarUrl) set.avatarUrl = identity.avatarUrl;
        let updatedUser;
        try {
            updatedUser = await User.findByIdAndUpdate(req.user._id, { $set: set }, {
                returnDocument: "after",
                runValidators: true
            }).select("-password");
        } catch (err) {
            if (err?.code === 11000) {
                return res.status(409).json({ message: "This Google account is already used by another Sova account." });
            }
            throw err;
        }
        if(!updatedUser){
            return res.status(404).json({ message: "User doesn't exist" });
        }
        res.status(200).json(await profileFor(updatedUser));
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "Internal server error"
        })
    }
};

// Only allowed when a password is set, so nobody can lock themselves out of their account.
export const unlinkGoogle = async (req,res) =>{
    try{
        if (!req.user.googleId) {
            return res.status(200).json(await profileFor(req.user));
        }
        const hasPassword = await User.exists({ _id: req.user._id, password: { $type: "string" } });
        if (!hasPassword) {
            return res.status(400).json({ message: "Set a password first, so you can still sign in without Google." });
        }
        const updatedUser = await User.findByIdAndUpdate(
            req.user._id,
            { $unset: { googleId: 1, avatarUrl: 1 } },
            { returnDocument: "after" }
        ).select("-password");
        if(!updatedUser){
            return res.status(404).json({ message: "User doesn't exist" });
        }
        res.status(200).json(await profileFor(updatedUser));
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "Internal server error"
        })
    }
};

// Setting a password needs a recent sign-in: otherwise someone who briefly got hold of a session
// could add their own password and keep the account. Settings then asks to confirm with Google.
const RECENT_SIGN_IN_SECONDS = 10 * 60;

const signedInRecently = (req) => {
    const sessionStart = Number.isFinite(req.tokenPayload?.sst) ? req.tokenPayload.sst : req.tokenPayload?.iat;
    return Number.isFinite(sessionStart) && Math.floor(Date.now() / 1000) - sessionStart <= RECENT_SIGN_IN_SECONDS;
};

// Settings > Security: "confirm it's you" with the Google account that is connected. Starts a fresh
// session on this device (the old token is retired).
export const reauthWithGoogle = async (req,res) =>{
    try{
        const identity = await readGoogleIdentity(req, res);
        if (!identity) return;
        if (!req.user.googleId || identity.googleId !== req.user.googleId) {
            return res.status(403).json({ message: "Choose the Google account that is connected to Sova." });
        }
        res.cookie("token", createToken(req.user.email, req.user._id), cookieOption);
        try {
            await blockCurrentToken(req);
        } catch (blockError) {
            console.error("Retiring the previous token failed:", blockError);
        }
        res.status(200).json({ message: "Confirmed" });
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "Internal server error"
        })
    }
};

// For accounts made with Google, which have no password yet. Changing an existing password goes
// through changePassword, which asks for the current one.
export const setPassword = async (req,res) =>{
    try{
        const validation = setPasswordSchema.safeParse(req.body);
        if(!validation.success){
            return res.status(400).json({ message: validation.error.issues[0].message });
        }
        if (!signedInRecently(req)) {
            return res.status(403).json({
                message: "For your security, confirm it's you with Google before setting a password.",
                code: "REAUTH_REQUIRED"
            });
        }
        const hashedPassword = await bcrypt.hash(validation.data.newPassword, 12);
        // Only sets it when there is none, in one step, so this can never replace a password.
        const result = await User.updateOne(
            { _id: req.userId, password: { $exists: false } },
            { $set: { password: hashedPassword } }
        );
        if (result.matchedCount !== 1) {
            return res.status(400).json({ message: "You already have a password. Use Change password instead." });
        }
        res.status(200).json({ message: "Password set" });
    }catch(err){
        console.log(err);
        res.status(500).json({
            message: "Internal server error"
        })
    }
};
export const deleteAccount = async (req,res) =>{
    let session;
    try{
        const userId = req.user._id;

        session = await mongoose.startSession();

        await session.withTransaction(async () => {
            await Message.deleteMany({ userId }, { session });
            await Chat.deleteMany({ userId }, { session });
            const deletedUser = await User.deleteOne({ _id: userId }, { session });

            if (deletedUser.deletedCount !== 1) {
                throw new Error("User no longer exists");
            }
        });

        // Best-effort cleanup: the account is already gone, so failures here must not fail the request.
        try {
            await blockCurrentToken(req);
            await redisClient.del(`token-usage:${userId}`);
        } catch (cleanupError) {
            console.error("Cleanup after account deletion failed:", cleanupError);
        }

        res.clearCookie("token", clearCookieOption);

        res.status(200).json({
            message: "Account deleted successfully"
        });
    }catch(err){
        console.log(err);
        return res.status(500).json({
            message: "Internal server error"
        })
    }finally{
        if(session){
            try {
                await session.endSession();
            } catch (error) {
                console.error("MongoDB session cleanup failed:", error);
            }
        }
    }
};
