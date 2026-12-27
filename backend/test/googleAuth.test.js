import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import {
    googleVerifier, identityFromPayload, nameFromGoogle, GoogleTokenError, GOOGLE_CLIENT_ID,
} from "../src/utils/googleAuth.js";
import { googleCredentialSchema, setPasswordSchema } from "../src/validators/user.Validator.js";

const good = {
    iss: "https://accounts.google.com",
    aud: GOOGLE_CLIENT_ID,
    sub: "110169484474386276334",
    email: " Sajid.Kelkar@Gmail.com ",
    email_verified: true,
    name: "Sajid Kelkar",
    picture: "https://lh3.googleusercontent.com/a/abc123=s96-c",
};

test("a verified Google identity is accepted and normalised", () => {
    assert.deepEqual(identityFromPayload(good), {
        googleId: "110169484474386276334",
        email: "sajid.kelkar@gmail.com",
        name: "Sajid Kelkar",
        avatarUrl: "https://lh3.googleusercontent.com/a/abc123=s96-c",
    });
    assert.equal(identityFromPayload({ ...good, iss: "accounts.google.com" }).googleId, good.sub);
});

test("tokens for another app, from another issuer or without an account id are refused", () => {
    for (const bad of [{ aud: "someone-else.apps.googleusercontent.com" }, { iss: "https://evil.example" }, { sub: "" }]) {
        assert.throws(() => identityFromPayload({ ...good, ...bad }), GoogleTokenError, JSON.stringify(bad));
    }
    assert.throws(() => identityFromPayload(null), GoogleTokenError);
});

test("unverified or missing emails are refused", () => {
    assert.throws(() => identityFromPayload({ ...good, email_verified: false }), /not verified/);
    assert.throws(() => identityFromPayload({ ...good, email_verified: "true" }), /not verified/);
    assert.throws(() => identityFromPayload({ ...good, email: undefined }), /not verified/);
});

test("only Google-hosted HTTPS photos are kept", () => {
    assert.equal(identityFromPayload({ ...good, picture: "http://lh3.googleusercontent.com/a" }).avatarUrl, undefined);
    assert.equal(identityFromPayload({ ...good, picture: "https://evil.example/x.png" }).avatarUrl, undefined);
    assert.equal(identityFromPayload({ ...good, picture: "https://googleusercontent.com.evil.example/x" }).avatarUrl, undefined);
    assert.equal(identityFromPayload({ ...good, picture: "javascript:alert(1)" }).avatarUrl, undefined);
});

test("names from Google always fit the profile rules", () => {
    assert.equal(nameFromGoogle("  Sajid   Kelkar ", "x@y.co"), "Sajid Kelkar");
    assert.equal(nameFromGoogle("Al", "alexander@gmail.com"), "alexander");
    assert.equal(nameFromGoogle("", "a@b.co"), "Sova user");
    assert.equal(nameFromGoogle("x".repeat(60), "a@b.co").length, 30);
});

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

test("a token not signed by Google is refused by the real verifier", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const header = b64({ alg: "RS256", typ: "JWT", kid: "not-a-google-key" });
    const now = Math.floor(Date.now() / 1000);
    const body = b64({ ...good, iat: now, exp: now + 3600 });
    const signature = createSign("RSA-SHA256").update(`${header}.${body}`).sign(privateKey).toString("base64url");
    await assert.rejects(googleVerifier.verify(`${header}.${body}.${signature}`), GoogleTokenError);
});

test("garbage credentials are refused before any network call", async () => {
    await assert.rejects(googleVerifier.verify("short"), GoogleTokenError);
    await assert.rejects(googleVerifier.verify("x".repeat(5000)), GoogleTokenError);
    await assert.rejects(googleVerifier.verify(undefined), GoogleTokenError);
});

test("request bodies are strict", () => {
    assert.equal(googleCredentialSchema.safeParse({ credential: "x".repeat(40) }).success, true);
    assert.equal(googleCredentialSchema.safeParse({ credential: "x".repeat(40), email: "a@b.co" }).success, false);
    assert.equal(setPasswordSchema.safeParse({ newPassword: "N3w!Passw0rd" }).success, true);
    assert.equal(setPasswordSchema.safeParse({ newPassword: "weak" }).success, false);
});