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
      // Bare field fixtures initialize only text dates. The other registry
      // entries load via readers.js or explicit controls in individual tests.
      if (
        file === "src/custom/control-fields.js" &&
        ref.endsWith("-controls.js") &&
        ref !== "./text-date-controls.js"
      )
        continue;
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
  // Set iteration visits new parents once, including re-exports and helper chains.
  for (const file of affected) {
    if (!isInput(file)) continue;
    const { base, name } = path.posix.parse(file);
    suites.add(name);
    if (file.startsWith(adapterDir)) families.add(name);
    // Entries wire features into the shipped bundle. Their tests often
    // invoke the feature directly, without naming the browser entry.
    if (file.startsWith("source/entries/") && changed.includes(file)) {
      families.add(name.split("-")[0]);
      suites.add("packaged-routing");
      suites.add("content-modules");
    }
    for (const key of file.startsWith(adapterDir)
      ? [file, base]
      : [file, base, name]) {
      inputs.add(key);
      for (const parent of parents.get(key) || []) affected.add(parent);
    }
    if (name.endsWith("-controls")) {
      const control = name.slice(0, -"-controls".length);
      families.add(control);
      families.add(control.split("-")[0]);
      families.add("component");
      suites.add("platform-controls");
    }
  }
  // Related policy tests enter through independent APIs.
  if (suites.has("automatic-fill")) {
    families.add("automatic");
    suites.add("navigation-settings");
  }
  if (
    suites.has("automatic-fill") ||
    [...suites].some((name) => name.split("-").includes("review"))
  ) {
    families.add("review");
    for (const test of [
      "recover-review",
      "page-review",
      "deferred-review-view",
    ])
      suites.add(test);
  }
  if (suites.has("control-fields")) {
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
      [...fixtureInputs(text)].some((ref) => inputs.has(ref))
    )
      selected.push(file);
  }
  return selected;
}
