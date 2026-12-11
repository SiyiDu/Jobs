import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { buildPackage } from "./build.mjs";
import { discardCandidate } from "./package-state.mjs";

const require = createRequire(import.meta.url);

export async function verifyBrowser(
  name,
  viewport,
  verify,
  {
    stage,
    root = path.resolve(import.meta.dirname, ".."),
    build = buildPackage,
    chromium = require(process.argv[2] || "playwright-core").chromium,
  } = {},
) {
  const output = path.resolve(root, "../../work", name);
  await fs.mkdir(output, { recursive: true });
  const candidate = stage ? { stage } : await build();
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.argv[3],
      headless: true,
    });
    const page = await browser.newPage({ viewport });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route(/^https?:/, (route) => route.abort());
    await verify({ ...candidate, page, errors, output });
  } finally {
    try {
      await browser?.close();
    } finally {
      if (!stage) await discardCandidate(root, candidate.stage);
    }
  }
}
