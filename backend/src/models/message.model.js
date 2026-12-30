import mongoose from "mongoose";

const messageSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true
  },
  chatId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Chat",
    required: true
  },
  role: {
    type: String,
    enum: ["user", "assistant"],
    required: true
  },
  content: {
    type: String,
    // A message may be only files, without text.
    required: function () {
      return !(this.attachments?.length > 0);
    },
    default: ""
  },
  // Files attached to a user's message (see utils/attachments.js). Documents keep their text so
  // follow-up questions work; images keep only their name.
  attachments: {
    type: [
      {
        _id: false,
        kind: { type: String, enum: ["image", "document"], required: true },
        name: { type: String, maxlength: 120, required: true },
        text: { type: String },
        chars: { type: Number }
      }
    ],
    default: undefined
  },
  tokens: {
    type: Number,
    default: 0
  },
  // Web pages a reply was based on (title and https link), shown under the reply.
  sources: {
    type: [
      {
        _id: false,
        title: { type: String, maxlength: 200 },
        url: { type: String, maxlength: 2048 }
      }
    ],
    default: undefined
  },

  usage: {
    promptTokens: {
      type: Number,
      default: 0
    },
    completionTokens: {
      type: Number,
      default: 0
    },
    totalTokens: {
      type: Number,
      default: 0
    }

  }
},{timestamps: true});

// The text of attached documents is for the model; the browser gets only the file names.
messageSchema.set("toJSON", {
  transform(_doc, ret) {
    for (const attachment of ret.attachments || []) delete attachment.text;
    return ret;
  }
});

messageSchema.index({ chatId: 1, createdAt: 1 });
messageSchema.index({ userId: 1, createdAt: -1 });

const Message = mongoose.model("Message",messageSchema);

export default Message;