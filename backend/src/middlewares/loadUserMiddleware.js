import User from "../models/user.model.js";
import { resetUsageIfNeeded } from "../utils/userUsage.js";
import { takePrefetched } from "./sendPrefetch.js";

const loadUserMiddleware = async (req, res, next) => {
    try {
        const prefetched = await takePrefetched(req, "user");
        const existingUser = prefetched ? prefetched.value : await User.findById(req.userId).select("-password");

        if (!existingUser) {
            return res.status(404).json({
                message: "User doesn't exist"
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
