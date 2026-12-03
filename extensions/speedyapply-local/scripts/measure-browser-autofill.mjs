// Run measure:page to capture a source bundle before editing. Supply that file
// as the optional third argument to compare identical forms in isolated Chrome.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { readCustomModules } from "../tests/helpers/runtime-source.mjs";

const [playwright = "playwright-core", executablePath, baselineFile] =
  process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)(playwright);
const current = (
  await readCustomModules([
    "page-actions",
    "platform-config",
    "option-match",
    "profile-answers",
    "dom-wait",
    "control-fields",
    "form-pipeline",
    "operation-context",
    "review-presenter",
    "ai-review",
    "automatic-fill",
  ])
).join("\n");
const versions = { current };
if (baselineFile) versions.baseline = await fs.readFile(baselineFile, "utf8");
const browser = await chromium.launch({ executablePath, headless: true });
const application = [
  ["First name", "text", "Alex"],
  ["Last name", "text", "Example"],
  ["Email", "email", "alex@example.org"],
  ["Phone", "tel", "5550100000"],
  ["City", "text", "Example City"],
  ["Postal code", "text", "10001"],
  ["Portfolio", "url", "https://example.org/portfolio"],
  ["Current employer", "text", "Example Company"],
  ["Job title", "text", "Engineer"],
  ["Work location", "select", "Remote"],
  ["Availability", "select", "Now"],
  ["Additional information", "textarea", "Synthetic application."],
];
function measureForm(fields) {
  const controls = fields.map(([question, type, answer]) => {
    const control =
      type === "select"
        ? `<select required><option value="">Select one</option><option>${answer}</option></select>`
        : type === "textarea"
          ? "<textarea required></textarea>"
          : `<input type="${type}" required>`;
    return `<label>${question}${control}</label>`;
  });
  return {
    html: "<form>" + controls.join("") + "</form>",
    answers: Object.fromEntries(
      fields.map(([question, , answer]) => [question, answer]),
    ),
  };
}
async function sample(fixture, source) {
  const page = await browser.newPage();
  try {
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: fixture.html,
      }),
    );
    await page.goto("https://fixture.example/apply");
    await page.evaluate(() => {
      globalThis.fixtureProfile = { profileName: "Synthetic" };
      globalThis.chrome = {
        runtime: {
          sendMessage: async (message) => {
            if (message.type === "jobs:tab-profile")
              return { data: { id: "fixture", profile: fixtureProfile } };
            throw Error("Unexpected message " + message.type);
          },
        },
      };
      globalThis.JobsDiagnostics = {
        note: (type, _node, detail) => {
          if (type === "auto_run_timing")
            globalThis.fixtureTiming = JSON.parse(detail);
        },
      };
    });
    await page.addScriptTag({ content: source });
    const result = await page.evaluate(async (answers) => {
      const start = performance.now();
      const completed = await JobsAutomatic.advance({
        root: document.querySelector("form"),
        profile: fixtureProfile,
        action: "fill",
        resolveAnswers: async (rows) =>
          rows.map((row, index) => ({
            index,
            answer: answers[row.question],
            status: "answered",
            source: "profile",
          })),
      });
      const ms = performance.now() - start;
      const correct = [
        ...document.querySelectorAll("input,textarea,select"),
      ].filter((el, i) => el.value === Object.values(answers)[i]).length;
      return {
        ms,
        completed,
        correct,
        scans: fixtureTiming.scans,
        writes: fixtureTiming.writes.writes,
      };
    }, fixture.answers);
    const size = Object.keys(fixture.answers).length;
    assert.equal(result.completed, true);
    assert.equal(result.correct, size);
    assert.equal(result.writes, size);
    return result;
  } finally {
    await page.close();
  }
}
try {
  for (const fields of [
    application,
    ...[60, 240].map((size) =>
      Array.from({ length: size }, (_, i) => [
        "Question " + i,
        "text",
        "Synthetic Question " + i,
      ]),
    ),
  ]) {
    const fixture = measureForm(fields);
    const size = fields.length;
    const samples = Object.fromEntries(
      Object.keys(versions).map((name) => [name, []]),
    );
    for (let i = 0; i < 7; i++) {
      const entries = Object.entries(versions);
      for (const [name, source] of i % 2 ? entries.reverse() : entries)
        samples[name].push(await sample(fixture, source));
    }
    console.log(JSON.stringify({ size, chrome: browser.version(), samples }));
  }
} finally {
  await browser.close();
}
