import { OAuth2Client } from "google-auth-library";

// The OAuth client ID is public (Google shows it on every sign-in page), so a default is kept here.
// Set GOOGLE_CLIENT_ID to use a different one.
export const GOOGLE_CLIENT_ID = (
    process.env.GOOGLE_CLIENT_ID || "146044650888-cqomdfv7lli1v6vc06pgqp0v8i03pt99.apps.googleusercontent.com"
).trim();

const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
const MAX_CREDENTIAL_LENGTH = 4096;

// The library downloads Google's public signing keys and caches them.
const client = new OAuth2Client();

/** Downloads Google's public signing keys ahead of time (the library caches them). Never throws. */
export const warmUpGoogleKeys = () =>
    client.getFederatedSignonCertsAsync().catch((error) => {
        console.error("Could not pre-load Google sign-in keys:", error?.message || error);
    });

/** A Google sign-in that must be refused. The message is safe to show to the user. */
export class GoogleTokenError extends Error {}

// Only keep profile photos served by Google, over HTTPS.
const safeAvatarUrl = (value) => {
    if (typeof value !== "string" || value.length > 500) return undefined;
    try {
        const url = new URL(value);
        const googleHost = url.hostname === "googleusercontent.com" || url.hostname.endsWith(".googleusercontent.com");
        return url.protocol === "https:" && googleHost ? url.toString() : undefined;
    } catch {
        return undefined;
    }
};

// `verify` is an object method (not a bare function) so the local test setup can replace it.
export const googleVerifier = {
    /**
     * Checks a "Sign in with Google" ID token: Google's signature, that it was issued for this app
     * (audience), by Google (issuer), that it has not expired, and that the email is verified.
     */
    async verify(credential) {
        if (typeof credential !== "string" || credential.length < 20 || credential.length > MAX_CREDENTIAL_LENGTH) {
            throw new GoogleTokenError("Google sign-in failed. Please try again.");
        }
        let payload;
        try {
            const ticket = await client.verifyIdToken({ idToken: credential, audience: GOOGLE_CLIENT_ID });
            payload = ticket.getPayload();
        } catch {
            throw new GoogleTokenError("Google could not confirm this sign-in. Please try again.");
        }
        return identityFromPayload(payload);
    },
};

/** The checks applied to a token's contents after Google's signature has been verified. */
export const identityFromPayload = (payload) => {
    if (!payload || !GOOGLE_ISSUERS.has(payload.iss) || payload.aud !== GOOGLE_CLIENT_ID || !payload.sub) {
        throw new GoogleTokenError("Google could not confirm this sign-in. Please try again.");
    }
    if (typeof payload.email !== "string" || payload.email_verified !== true) {
        throw new GoogleTokenError("Your Google account's email address is not verified.");
    }
    return {
        googleId: String(payload.sub),
        email: payload.email.trim().toLowerCase(),
        name: typeof payload.name === "string" ? payload.name : "",
        avatarUrl: safeAvatarUrl(payload.picture),
    };
};

/** A display name that fits the profile rules (3 to 30 characters). */
export const nameFromGoogle = (name, email) => {
    const clean = String(name || "").replace(/\s+/g, " ").trim().slice(0, 30).trim();
    if (clean.length >= 3) return clean;
    const fromEmail = String(email || "").split("@")[0].replace(/[^\p{L}\p{N}._-]/gu, "").slice(0, 30);
    return fromEmail.length >= 3 ? fromEmail : "Sova user";
};
