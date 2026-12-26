import mongoose from "mongoose";
import { TOKEN_LIMIT, TOKEN_WINDOW_SECONDS } from "../config/usage.js";

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true
  },
  age: {
    type: Number
  },
  email: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    lowercase: true
  },
  password: {
    type: String,
    required: true
  },

  // Personalization the user writes themselves. Sent to the AI with every reply (see chatContext).
  preferences: {
    nickname: {
      type: String,
      trim: true,
      maxlength: 30
    },
    about: {
      type: String,
      trim: true,
      maxlength: 400
    },
    replyStyle: {
      type: String,
      enum: ["balanced", "concise", "detailed", "friendly"],
      default: "balanced"
    }
  },
  usage: {
    tokenUsed: {
      type: Number,
      default: 0
    },
    tokenLimit: {
      type: Number,
      default: TOKEN_LIMIT
    },
    resetAt: {
      type: Date,
      default: () => new Date(Date.now() + TOKEN_WINDOW_SECONDS * 1000)
    },
    totalTokenUsed: {
      type: Number,
      default: 0
    }
    
  }
  
},{timestamps: true});

const User = mongoose.model("User",userSchema);

export default User;