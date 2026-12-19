import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "@babel/parser";
import { nativePackage } from "./helpers/native-package.mjs";
test("packaged services use explicit ES imports and exports without a global service registry", async () => {
  const result = await nativePackage();
  // Verification snapshots link the installed dependencies. Bundle names
  // must stay relative to the snapshot on hosted and personal machines.
  for (const filename of await fs.readdir(result.stage, { recursive: true })) {
    if (!filename.endsWith(".js")) continue;
    const code = await fs.readFile(path.join(result.stage, filename), "utf8");
    assert.doesNotMatch(
      code,
      /(?:\.\.\/)+(?:Users|home|private|[A-Za-z]:)\/[^"'\n]+?\/node_modules\//,
      filename,
    );
  }
  const files = new Set([
    ...JSON.parse(
      await fs.readFile(
        path.join(result.stage, "content-modules.json"),
        "utf8",
      ),
    ),
    ...JSON.parse(
      await fs.readFile(
        path.join(result.stage, "background-modules.json"),
        "utf8",
      ),
    ),
  ]);
  for (const name of files) {
    if (name.startsWith("node_modules/")) continue;
    const source = await fs.readFile(
      new URL("../" + name, import.meta.url),
      "utf8",
    );
    parse(source, { sourceType: "module" });
    assert(!/globalThis\.Jobs\w+\s*=/.test(source), name);
  }
  const config = JSON.parse(
    await fs.readFile(new URL("../jsconfig.json", import.meta.url), "utf8"),
  );
  assert.equal(config.compilerOptions.checkJs, true);
  assert.equal(config.compilerOptions.noEmit, true);
});

test("extension source has no static import or re-export cycles", async () => {
  const edges = new Map();
  for (const root of ["source", "src/custom"]) {
    for (const name of await fs.readdir(root, { recursive: true })) {
      if (!/\.jsx?$/.test(name)) continue;
      const file = path.join(root, name);
      const source = await fs.readFile(file, "utf8");
      // A runtime getter on an injected object would be invisible to the
      // import graph. Readers and the fill pipeline cannot call back that way.
      if (
        [
          "answer-memory.js",
          "control-fields.js",
          "automatic-fill.js",
          "fill-observer.js",
          "page-state.js",
          "readers.js",
        ].includes(path.basename(file))
      ) {
        assert.doesNotMatch(source, /\bJobsPageSession\b/, file);
      }
      const { program } = parse(source, {
        sourceType: "module",
        plugins: ["jsx"],
      });
      // The page controller owns binding and receipt changes. Fill owns
      // the running attempt. All other readers only get live page facts.
      for (const node of program.body) {
        if (!node.source?.value?.endsWith("/page-state.js")) continue;
        for (const spec of node.specifiers || []) {
          const symbol = spec.imported?.name;
          if (symbol === "pageFacts") continue;
          const owner =
            symbol === "fillState" ? "automatic-fill.js" : "control-content.js";
          assert.equal(path.basename(file), owner, file + " imports " + symbol);
        }
      }
      edges.set(
        file,
        program.body
          .filter((node) => node.source?.value?.startsWith("."))
          .map((node) => path.join(path.dirname(file), node.source.value)),
      );
    }
  }
  // A one-way import can reintroduce a caller dependency without forming a cycle.
  // Reading and committing a field may depend on DOM facts, not on the
  // running application. Only the run coordinates answering and navigation.
  const fieldOwners = [
    "control-fields.js",
    "automatic-fill.js",
    "form-pipeline.js",
    "fill-pass.js",
    "fill-navigation.js",
    "fill-review.js",
    "submission-guard.js",
  ];
  const layers = new Map([
    [
      "page-state.js",
      [
        ...fieldOwners,
        "control-content.js",
        "answer-memory.js",
        "fill-observer.js",
      ],
    ],
    ["answer-memory.js", ["control-content.js"]],
    ["automatic-fill.js", ["control-content.js"]],
    ["fill-observer.js", ["control-content.js"]],
    ["field-context.js", fieldOwners],
    ["field-values.js", fieldOwners],
    ["field-row.js", fieldOwners],
    ["field-commit.js", fieldOwners],
    [
      "fill-review.js",
      [
        "automatic-fill.js",
        "fill-pass.js",
        "fill-navigation.js",
        "submission-guard.js",
      ],
    ],
    [
      "fill-pass.js",
      [
        "automatic-fill.js",
        "fill-review.js",
        "fill-navigation.js",
        "submission-guard.js",
      ],
    ],
    [
      "fill-navigation.js",
      [
        "automatic-fill.js",
        "fill-pass.js",
        "fill-rules.js",
        "fill-supplement.js",
      ],
    ],
    [
      "control-observations.js",
      [
        "diagnostics.js",
        "field-ledger.js",
        "control-fields.js",
        "form-pipeline.js",
      ],
    ],
    [
      "page-lifetime.js",
      [
        "control-content.js",
        "submission-guard.js",
        "form-pipeline.js",
        "page-actions.js",
      ],
    ],
    ["workday-controls.js", ["platform-config.js", "control-fields.js"]],
    ["platform-config.js", ["control-fields.js", "form-pipeline.js"]],
    ["sync-requests.js", ["sync.js", "management-sync.js", "tab-profiles.js"]],
    ["sync-state.js", ["sync.js", "management-sync.js", "sync-requests.js"]],
    ["management-sync.js", ["sync.js", "tab-profiles.js"]],
    ["recovery-pause.js", ["management-sync.js", "sync.js"]],
    ["review-model.js", ["form-pipeline.js", "automatic-fill.js"]],
    [
      "diagnostic-fields.js",
      ["form-pipeline.js", "automatic-fill.js", "control-content.js"],
    ],
    [
      "diagnostics.js",
      [
        "control-fields.js",
        "platform-config.js",
        "form-pipeline.js",
        "automatic-fill.js",
      ],
    ],
    [
      "field-ledger.js",
      [
        "form-pipeline.js",
        "automatic-fill.js",
        "ai-review.js",
        "diagnostics.js",
      ],
    ],
    [
      "control-fields.js",
      [
        "automatic-fill.js",
        "form-pipeline.js",
        "control-content.js",
        "diagnostics.js",
      ],
    ],
    [
      "page-actions.js",
      [
        "control-content.js",
        "automatic-fill.js",
        "form-pipeline.js",
        "submission-guard.js",
      ],
    ],
    [
      "automatic-flow.js",
      ["automatic-fill.js", "ai-review.js", "control-content.js"],
    ],
    ["completion-issues.js", ["console.jsx", "review-view.js", "ai-review.js"]],
  ]);
  for (const [name, denied] of layers) {
    const dependencies = edges.get(path.join("src/custom", name));
    assert(dependencies, name);
    for (const target of dependencies)
      assert(!denied.includes(path.basename(target)), name + " → " + target);
  }
  const done = new Set(),
    active = new Set();
  function visit(file) {
    if (done.has(file)) return;
    assert(!active.has(file), [...active, file].join(" -> "));
    active.add(file);
    for (const next of edges.get(file) || []) visit(next);
    active.delete(file);
    done.add(file);
  }
  for (const file of edges.keys()) visit(file);
});
