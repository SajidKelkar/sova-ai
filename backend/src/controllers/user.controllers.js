import User from "../models/user.model.js";
import Chat from "../models/chat.model.js";
import Message from "../models/message.model.js"
import mongoose from "mongoose";
import bcrypt from "bcrypt";
import { signupSchema, loginSchema, updateProfileSchema, changePasswordSchema } from "../validators/user.Validator.js";
import { redisClient } from "../config/redis.js";
import { createToken, cookieOption, clearCookieOption, SESSION_MAX_SECONDS, sessionsResetKey } from "../utils/authToken.js";
import { hitRateLimit } from "../utils/rateLimit.js";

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
            email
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

        const userExists = await User.findOne({email});

        if(!userExists){
            await bcrypt.compare(password, await dummyPasswordHash);
            return res.status(401).json({
                message: "Invalid credentials"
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

        res.status(200).json({
            message: "user logged in successfully",
            name: userExists.name,
            age: userExists.age,
            email: userExists.email,
            usage: userExists.usage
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

// What the app may see about a user. Never includes the password hash.
const toProfile = (user) => ({
    name:  user.name,
    age:   user.age,
    email: user.email,
    usage: user.usage,
    createdAt: user.createdAt,
    preferences: {
        nickname: user.preferences?.nickname || null,
        about: user.preferences?.about || null,
        replyStyle: user.preferences?.replyStyle || "balanced"
    }
});

export const profile = (req,res) =>{
    try{
        res.status(200).json(toProfile(req.user))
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
        res.status(200).json(toProfile(updatedUser));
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
