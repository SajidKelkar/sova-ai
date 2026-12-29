import User from "../models/user.model.js";
import { resetUsageIfNeeded } from "../utils/userUsage.js";
import { takePrefetched } from "./sendPrefetch.js";

const loadUserMiddleware = async (req, res, next) => {
    try {
        const prefetched = await takePrefetched(req, "user");
        const existingUser = prefetched ? prefetched.value : await User.findById(req.userId).select("-password");

        if (!existingUser) {
            // The account was deleted (for example on another device) while this session was still
            // valid. 401 makes the app sign out cleanly instead of failing on every action.
            return res.status(401).json({
                message: "This account no longer exists. Please sign in again."
            });
        }

        req.user = await resetUsageIfNeeded(existingUser);
        // A reset clears the Redis usage counter, so a counter read before it is out of date.
        req.usageWasReset = req.user !== existingUser;

        next();
    } catch (error) {
        console.log("Load user error:", error);

        return res.status(500).json({
            message: "Internal server error"
        });
    }
};

export default loadUserMiddleware;
