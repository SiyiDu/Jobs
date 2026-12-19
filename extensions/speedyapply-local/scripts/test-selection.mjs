import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "@babel/parser";

const moduleFile = /\.(?:js|jsx|mjs)$/;
const testFile = /^tests\/[^/]+\.test\.mjs$/;
const adapterDir = "source/content/adapters/";
const isInput = (file) =>
  !testFile.test(file) &&
  (moduleFile.test(file) || file.startsWith("tests/fixtures/"));

// A fixture can load a URL, a short module name or an inline bundle.
function* fixtureInputs(text) {
  for (const [, name] of text.matchAll(
    /["'`](?:[.\w/-]+\/)?([\w-]+(?:\.(?:m?js|jsx|json))?)["'`]/g,
  ))
    yield name;
}

async function consumers(root, files) {
  const parents = new Map();
  function link(input, consumer) {
    if (!parents.has(input)) parents.set(input, new Set());
    parents.get(input).add(consumer);
  }
  for (const file of files) {
    const text = await fs.readFile(path.join(root, file), "utf8");
    // Generic loaders describe many possible modules. A specific fixture
    // chooses which ones to initialize.
    if (file.startsWith("tests/helpers/") && !file.endsWith("-source.mjs")) {
      for (const ref of fixtureInputs(text)) link(ref, file);
      continue;
    }
    // Offline replay builds an inline entry with its own resolve directory.
    if (file.startsWith("scripts/") && /\bstdin\s*:\s*\{/.test(text)) {
      for (const ref of fixtureInputs(text))
        if (moduleFile.test(ref)) link(ref, file);
    }
    const { program } = parse(text, { sourceType: "module", plugins: ["jsx"] });
    for (const node of program.body) {
      const ref = node.source?.value;
      if (!ref?.startsWith(".")) continue;
      link(path.posix.join(path.posix.dirname(file), ref), file);
    }
  }
  return parents;
}

export async function affectedTests(root, current, changed) {
  const files = Object.keys(current);
  const affected = new Set(changed);
  const modules = changed.filter(isInput);
  const selected = files.filter(
    (file) => testFile.test(file) && affected.has(file),
  );
  if (!modules.length) return selected;
  const parents = await consumers(
    root,
    files.filter(
      (file) =>
        moduleFile.test(file) && !testFile.test(file) && !affected.has(file),
    ),
  );
  const inputs = new Set();
  const suites = new Set();
  const families = new Set();
  const platforms = new Set(
    files
      .filter((f) => f.startsWith(adapterDir))
      .map((f) => path.posix.parse(f).name),
  );
  const sites = new Set();
  // Set iteration visits new parents once, including re-exports and helper chains.
  for (const file of affected) {
    if (!isInput(file)) continue;
    const { base, name } = path.posix.parse(file);
    suites.add(name);
    const adapter = file.startsWith(adapterDir);
    if (adapter) {
      families.add(name);
      if (changed.includes(file)) sites.add(name);
    }
    const control =
      name.endsWith("-controls") && name.slice(0, -"-controls".length);
    const platform = control && control.split("-")[0];
    const platformControl = platforms.has(platform);
    if (platformControl) sites.add(platform);
    // Entries wire features into the shipped bundle. Their tests often
    // invoke the feature directly, without naming the browser entry.
    if (file.startsWith("source/entries/") && changed.includes(file)) {
      families.add(name.split("-")[0]);
      suites.add("packaged-routing");
      suites.add("content-modules");
    }
    for (const key of adapter ? [file, base] : [file, base, name]) {
      inputs.add(key);
      for (const parent of parents.get(key) || []) {
        // Registration doesn't exercise every registered widget. A platform
        // control goes to that platform plus cross-platform reader contracts.
        if (
          control &&
          name !== "text-date-controls" &&
          parent === "src/custom/control-fields.js"
        )
          continue;
        if (
          platformControl &&
          [
            "src/custom/readers.js",
            "tests/helpers/readers.mjs",
            "src/custom/platform-config.js",
          ].includes(parent)
        )
          continue;
        // An adapter's imports are not changes to the router. Test the
        // public boundary and its fixtures, not every sibling adapter.
        if (adapter && parent === "source/content/routing.js") {
          suites.add("content-modules");
          suites.add("packaged-routing");
          continue;
        }
        // Follow extracted steps up to the public fill/reader boundary.
        // Direct changes to that boundary still reach all its consumers.
        if (
          !changed.includes(file) &&
          [
            "src/custom/automatic-fill.js",
            "src/custom/control-fields.js",
          ].includes(file) &&
          !parent.startsWith("tests/") &&
          parent !== "src/custom/readers.js"
        )
          continue;
        affected.add(parent);
      }
    }
    if (control) {
      suites.add("reader-regressions");
      families.add(control);
      families.add(control.split("-")[0]);
      families.add("component");
      suites.add("platform-controls");
    }
  }
  // Related policy tests enter through independent APIs.
  const review =
    modules.includes("src/custom/automatic-fill.js") ||
    [...suites].some((name) => name.split("-").includes("review"));
  if (suites.has("automatic-fill")) {
    families.add("automatic");
    for (const test of [
      "control-content",
      "required-gap-readiness",
      "review-answer",
      "review-confirmation",
      "review-readback",
      "adapter-submission-flow",
    ])
      suites.add(test);
    suites.add("navigation-settings");
  }
  if (review) {
    families.add("review");
    for (const test of [
      "recover-review",
      "page-review",
      "deferred-review-view",
    ])
      suites.add(test);
  }
  if (suites.has("fill-navigation")) {
    for (const test of [
      "workday-submit",
      "workday-lifecycle",
      "smartrecruiters-navigation",
      "status-flow",
      "packaged-routing",
    ])
      suites.add(test);
  }
  if (suites.has("fill-pass")) {
    for (const test of [
      "pipeline-invariants",
      "pipeline-contracts",
      "profile-answer-flow",
      "server-answer-flow",
    ])
      suites.add(test);
  }
  if (suites.has("control-fields")) {
    for (const test of [
      "control-content",
      "automatic-fill",
      "required-gap-readiness",
      "reader-regressions",
      "packaged-routing",
    ])
      suites.add(test);
    for (const test of [
      "review-answer",
      "review-confirmation",
      "review-readback",
      "navigation-settings",
      "automatic-flow-properties",
    ])
      suites.add(test);
    families.add("field");
    families.add("component");
    suites.add("semantic-fields");
    suites.add("platform-controls");
  }
  const direct = modules.map((file) => path.posix.basename(file));
  for (const file of files) {
    if (!testFile.test(file) || affected.has(file)) continue;
    const name = path.posix.basename(file, ".test.mjs");
    if (
      suites.has(name) ||
      [...families].some((id) => name === id || name.startsWith(id + "-"))
    ) {
      selected.push(file);
      continue;
    }
    const text = await fs.readFile(path.join(root, file), "utf8");
    if (
      direct.some((base) => text.includes(base)) ||
      (sites.size &&
        /adapter-run|native-package|control-fields|automatic-fill|helpers\/readers|content\/adapters/.test(
          text,
        ) &&
        [...sites].some((site) => text.toLowerCase().includes(site))) ||
      [...fixtureInputs(text)].some((ref) => inputs.has(ref))
    )
      selected.push(file);
  }
  return selected;
}
