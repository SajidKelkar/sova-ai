import {z} from "zod";

// bcrypt only uses the first 72 bytes of a password, so longer input would be silently truncated.
const MAX_PASSWORD_BYTES = 72;

// Shared by signup, profile editing and password changes, so the rules can never drift apart.
const nameSchema =
    z.string()
    .trim()
    .min(3, "Minumum length of name should be 3")
    .max(30, "Maximum length of name should be 30");

const ageSchema =
    z.number()
    .min(10,"Minimum age should be 10")
    .max(100,"Maximum age should be 100");

const passwordSchema =
    z.string()
    .min(8, "Your password should have at least 8 characters")
    .max(72, "Your password should have at most 72 characters")
    .refine(
        (value) => new TextEncoder().encode(value).length <= MAX_PASSWORD_BYTES,
        "Your password is too long"
    )
    .regex(/[A-Z]/,"Your password should have atleast one capital letter")
    .regex(/[a-z]/,"Your password should have atleast one small letter")
    .regex(/[0-9]/,"Your password should have atleast 1 number")
    .regex(/[^A-Za-z0-9]/, "Your password should have atleast one special character");

export const signupSchema = z.object({
    name: nameSchema,
    age: ageSchema.optional(),
    email:
        z.preprocess(
            (value)=> typeof value == "string" ? value.trim().toLowerCase():"",
            z.email("Email must be valid")
        ),
    password: passwordSchema,
});

export const REPLY_STYLES = ["balanced", "concise", "detailed", "friendly"];

// Optional free text: blank or null removes it.
const optionalText = (max, tooLong) =>
    z.string().trim().max(max, tooLong).nullable().optional()
        .transform((value) => (value === "" ? null : value));

// Only the name, age and personalization can be edited. Anything else (email, usage, ...) is
// rejected outright. Send age (or a text field) as null to remove it.
export const updateProfileSchema = z.strictObject({
    name: nameSchema.optional(),
    age: ageSchema.int("Age should be a whole number").nullable().optional(),
    nickname: optionalText(30, "What Sova calls you can be at most 30 characters"),
    about: optionalText(400, "About you can be at most 400 characters"),
    replyStyle: z.enum(REPLY_STYLES, { error: "Choose a reply style from the list" }).optional(),
}, { error: "Only your profile and personalization can be changed" }).refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    "There is nothing to update"
);

export const changePasswordSchema = z.object({
    currentPassword: z.string({ error: "Enter your current password" }).min(1, "Enter your current password").max(128),
    newPassword: passwordSchema,
}).refine(
    (data) => data.currentPassword !== data.newPassword,
    { message: "Your new password must be different from the current one", path: ["newPassword"] }
);

export const googleCredentialSchema = z.strictObject({
    credential: z.string({ error: "Google sign-in failed. Please try again." })
        .min(20, "Google sign-in failed. Please try again.")
        .max(4096, "Google sign-in failed. Please try again."),
}, { error: "Google sign-in failed. Please try again." });

// For accounts created with Google, which have no password yet.
export const setPasswordSchema = z.strictObject({
    newPassword: passwordSchema,
}, { error: "Enter a new password" });

export const loginSchema = z.object({
    email:
        z.preprocess(
            (value)=> typeof value == "string" ? value.trim().toLowerCase():"",
            z.email("Email must be valid")
        ),
    password:
        z.string().min(1, "Password is required").max(128),
});
