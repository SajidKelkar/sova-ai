// Runs the end-to-end suites one after another and reports which passed.
// Needs, running locally:
//   1. the test backend:            npm run server              (http://localhost:3000)
//   2. the frontend production build: npm run build && npm run preview -- --port 5173 --strictPort
//      (built with VITE_API_BASE_URL=http://localhost:3000)
// Usage: node run-all.mjs [suite ...]   e.g. node run-all.mjs ui google-api
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const output = path.join(here, "output");
const API = process.env.API_DIRECT || "http://localhost:3000";
const SITE = "http://localhost:5173";
const SUITE_TIMEOUT_MS = 12 * 60 * 1000;

// Browser suites first (they cover the whole app), then the API and security suites.
const ALL_SUITES = [
  "ui", "settings-ui", "google-ui", "reauth-ui", "phone-fixes", "phone-dialogs",
  "fast-first-screen", "signin-speed", "update-reload", "chat-stream-ui",
  "account-api", "settings-api", "personalization-api", "google-api", "reauth-api", "csrf-api", "stream-api",
];

const requested = process.argv.slice(2);
const unknown = requested.filter((name) => !ALL_SUITES.includes(name));
if (unknown.length) {
  console.error(`Unknown suite(s): ${unknown.join(", ")}\nAvailable: ${ALL_SUITES.join(", ")}`);
  process.exit(2);
}
const suites = requested.length ? requested : ALL_SUITES;

async function waitFor(url, label) {
  for (let i = 0; i < 120; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${label} is not running at ${url}`);
}

function runSuite(name) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [path.join(here, "tests", `${name}.mjs`)], {
      cwd: output,
      env: { ...process.env, API_DIRECT: API },
    });
    let log = "";
    child.stdout.on("data", (chunk) => (log += chunk));
    child.stderr.on("data", (chunk) => (log += chunk));
    const timer = setTimeout(() => {
      log += `\nTIMED OUT after ${SUITE_TIMEOUT_MS / 60000} minutes\n`;
      child.kill();
    }, SUITE_TIMEOUT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      fs.writeFileSync(path.join(output, `${name}.log`), log);
      const failedChecks = log.split("\n").filter((line) => /^\s*(FAIL\b|SCRIPT ERROR)/.test(line));
      const failed = code !== 0 || failedChecks.length > 0 || /SOME .*FAILED|CHECK\(S\) FAILED|TIMED OUT/.test(log);
      const passed = log.split("\n").filter((line) => /^\s*PASS\b/.test(line)).length;
      resolve({ name, failed, passed, failedChecks, seconds: Math.round((Date.now() - started) / 1000), tail: log.slice(-1500) });
    });
  });
}

fs.mkdirSync(path.join(output, "shots"), { recursive: true });
await waitFor(`${API}/health`, "The test backend (npm run server)");
await waitFor(SITE, "The frontend preview");

const results = [];
for (const name of suites) {
  process.stdout.write(`- ${name} ... `);
  const result = await runSuite(name);
  results.push(result);
  console.log(result.failed ? `FAILED (${result.failedChecks.length || "script error"})` : `ok (${result.passed} checks, ${result.seconds}s)`);
  if (result.failed) {
    for (const line of result.failedChecks.slice(0, 10)) console.log(`    ${line.trim()}`);
    if (!result.failedChecks.length) console.log(result.tail.replace(/^/gm, "    "));
    // On GitHub Actions each failure also becomes an annotation, shown on the run's summary page
    // (readable without opening the full log).
    if (process.env.GITHUB_ACTIONS) {
      const clean = (text) => text.replace(/%/g, "%25").replace(/\r/g, "").replace(/\n/g, "%0A").slice(0, 900);
      const lines = result.failedChecks.length ? result.failedChecks.slice(0, 10) : [result.tail.slice(-900)];
      for (const line of lines) console.log(`::error title=e2e ${name}::${clean(line.trim())}`);
    }
  }
}

const failed = results.filter((r) => r.failed);
const total = results.reduce((sum, r) => sum + r.passed, 0);
console.log(`\n${results.length - failed.length}/${results.length} suites passed, ${total} checks in total. Logs and screenshots: e2e/output/`);
process.exit(failed.length ? 1 : 0);