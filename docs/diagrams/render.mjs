// Renders the diagram sources in this folder to PNG images in docs/.
// Run from the e2e folder (which has Playwright): node ../docs/diagrams/render.mjs
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// Playwright is installed in e2e/.
const { chromium } = createRequire(path.join(here, "..", "..", "e2e", "package.json"))("playwright");
const b = await chromium.launch();
const page = await (await b.newContext({ viewport: { width: 2560, height: 1200 }, deviceScaleFactor: 1 })).newPage();
for (const name of ["architecture"]) {
  await page.goto(pathToFileURL(path.join(here, `${name}.html`)).href);
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  const out = path.join(here, "..", `${name}.png`);
  await page.locator("#page").screenshot({ path: out });
  console.log("wrote", out);
}
await b.close();
