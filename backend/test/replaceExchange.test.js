import test from "node:test";
import assert from "node:assert/strict";
import { planReplacement } from "../src/utils/replaceExchange.js";

// Newest first, as the controller loads them.
const chat = [
    { _id: "a4", role: "assistant" },
    { _id: "u3", role: "user" },
    { _id: "a2", role: "assistant" },
    { _id: "u1", role: "user" }
];

test("replace: the latest user message and its reply are replaced", () => {
    assert.deepEqual(planReplacement(chat, "u3"), ["u3", "a4"]);
});

test("replace: an older user message cannot be replaced", () => {
    assert.equal(planReplacement(chat, "u1"), null);
});

test("replace: a reply id or an unknown id is refused", () => {
    assert.equal(planReplacement(chat, "a4"), null);
    assert.equal(planReplacement(chat, "nope"), null);
});

test("replace: a latest user message without a reply is replaced alone", () => {
    assert.deepEqual(planReplacement([{ _id: "u5", role: "user" }, ...chat], "u5"), ["u5"]);
});

test("replace: empty chats and bad input are refused", () => {
    assert.equal(planReplacement([], "u1"), null);
    assert.equal(planReplacement(chat, 42), null);
    assert.equal(planReplacement(null, "u3"), null);
});

test("replace: ObjectId-like ids are compared as text", () => {
    const id = { toString: () => "65f0c0ffee" };
    assert.deepEqual(planReplacement([{ _id: { toString: () => "r" }, role: "assistant" }, { _id: id, role: "user" }], "65f0c0ffee"), ["65f0c0ffee", "r"]);
});
