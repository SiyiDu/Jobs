import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import {
  updateInstalled,
  snapshotSource,
  updateTests,
  releaseTests,
} from "../scripts/update-package.mjs";
import { verifyBrowser } from "../scripts/verify-browser.mjs";
import {
  requiredChecks,
  receiptName,
  sourceFingerprint,
  runtimeBuildId,
  installedFingerprint,
  packageFingerprint,
} from "../scripts/package-state.mjs";
import { packageFixture } from "./helpers/package-fixture.mjs";

function options(f, extra = {}) {
  return {
    root: f.root,
    assertPrimary: async () => {},
    generate: async () => {},
    snapshot: async (root) => ({ root, close: async () => {} }),
    build: f.build,
    check: async () => {},
    ...extra,
  };
}

test("browser checks clean only their own package even when launch or close fails", async (t) => {
  const f = await packageFixture();
  t.after(f.close);
  const chromium = {
    launch() {
      throw Error("failed launch");
    },
  };
  const check = (stage) =>
    verifyBrowser("fixture", {}, ({ page }) => assert(page), {
      root: f.root,
      build: f.build,
      chromium,
      stage,
    });
  await assert.rejects(check(), /failed launch/);
  assert(!(await fs.readdir(f.root)).includes(".build-update"));
  chromium.launch = () => ({
    newPage: () => ({ on() {}, route() {} }),
    close() {
      throw Error("failed close");
    },
  });
  await assert.rejects(check(), /failed close/);
  assert(!(await fs.readdir(f.root)).includes(".build-update"));
  await assert.rejects(check(f.staging), /failed close/);
  assert.equal(await f.code(".build-next"), "new");
});

test("a completed process's stale lock is recovered, while unknown locks are retained", async () => {
  const f = await packageFixture();
  const lockPath = path.join(f.root, ".build-update.lock");
  try {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    await new Promise((resolve, reject) => {
      child.on("exit", resolve);
      child.on("error", reject);
    });
    await fs.writeFile(
      lockPath,
      JSON.stringify({ pid: child.pid, startedAt: "2020-01-01" }),
    );
    await updateInstalled(options(f));
    assert.equal(await f.code("dist"), "combined");
    await fs.writeFile(lockPath, "unknown owner");
    await assert.rejects(updateInstalled(options(f)));
    assert.equal(await fs.readFile(lockPath, "utf8"), "unknown owner");
  } finally {
    await f.close();
  }
});
test("one update checks the combined source then installs and reports reload required", async () => {
  const f = await packageFixture(),
    checks = [];
  try {
    const result = await updateInstalled(
      options(f, { check: async (name) => checks.push(name) }),
    );
    assert.deepEqual(checks, requiredChecks);
    assert.equal(result.published, true);
    assert.equal(result.browserReloadRequired, true);
    assert.equal(await f.code("dist"), "combined");
    assert.equal(await f.code("artifacts/previous-dist"), "old");
    const receipt = JSON.parse(
      await fs.readFile(path.join(f.root, "dist", receiptName), "utf8"),
    );
    assert.deepEqual(receipt.checks, requiredChecks);
    assert(!(await fs.readdir(f.root)).includes(".build-update.lock"));
    assert(!(await fs.readdir(f.root)).includes(".build-update"));
  } finally {
    await f.close();
  }
});
test("reuse requires a matching snapshot, linked inputs and intact verified installation", async (t) => {
  const f = await packageFixture();
  t.after(f.close);
  const write = async (file, value) => {
    const target = path.resolve(f.root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, value);
  };
  await write("node_modules/.package-lock.json", "locked");
  const fixture = "../../services/jobs-radar/tests/case.json";
  await write(fixture, "first");
  await write("README.md", "first");
  const policy = "services/jobs-radar/config/operation-policy.md";
  await write("../../" + policy, "initial");
  const opts = options(f, {
    snapshot: async (root) => ({
      root,
      close: async () => {},
      files: [
        "services/jobs-radar/tests/case.json",
        "extensions/speedyapply-local/README.md",
        policy,
      ],
    }),
  });
  const first = await updateInstalled(opts);
  assert.equal(first.published, true);
  assert(first.timingsMs.total >= 0);
  await write("README.md", "edited documentation");
  await write("source/ARCHITECTURE.md", "documentation");
  const repeat = await updateInstalled({
    ...opts,
    check: () => assert.fail("already checked"),
    build: () => assert.fail("already built"),
  });
  assert.equal(repeat.unchanged, true);
  assert.equal(repeat.published, false);
  assert.equal(await f.code("artifacts/previous-dist"), "old");
  for (const [file, value] of [
    [fixture, "second"],
    ["../../" + policy, "edited policy"],
    [".qa/corpus/pages.json", "updated"],
    ["node_modules/.package-lock.json", "new dependencies"],
    ["src/fixture.js", "edit"],
    ["dist/code.js", "damaged"],
    [`dist/${receiptName}`, "{}"],
  ]) {
    await write(file, value);
    assert.equal((await updateInstalled(opts)).published, true, file);
  }
  assert.equal(
    (await updateInstalled({ ...opts, force: true })).published,
    true,
  );
});

test("local updates add changed tests, adapter suites and direct readers without unrelated suites", async (t) => {
  const f = await packageFixture();
  t.after(f.close);
  const inputs = {
    "source/content/adapters/example.js": "original",
    "src/custom/picker.js": "original",
    "tests/example-controls.test.mjs": "same",
    "tests/picker.test.mjs": "same",
    "tests/edited.test.mjs": "original",
    "tests/indirect-name.test.mjs": "same",
    "tests/unrelated.test.mjs": "same",
  };
  await fs.writeFile(
    path.join(f.root, "tests/indirect-name.test.mjs"),
    'readModule("src/custom/picker.js")',
  );
  await fs.writeFile(path.join(f.root, "tests/unrelated.test.mjs"), "");
  const files = await updateTests(
    f.root,
    {
      ...inputs,
      "source/content/adapters/example.js": "changed",
      "src/custom/picker.js": "changed",
      "tests/edited.test.mjs": "changed",
      "tests/new.test.mjs": "new",
    },
    inputs,
  );
  for (const name of [
    "source",
    "submission-guard",
    "receipt-proof",
    "example-controls",
    "picker",
    "indirect-name",
    "edited",
    "new",
  ])
    assert(files.includes(`tests/${name}.test.mjs`), name);
  assert(!files.includes("tests/unrelated.test.mjs"));
});

test("single edits to split modules keep their integration and policy suites", async () => {
  const hashes = {};
  await sourceFingerprint(process.cwd(), fs, hashes);
  const flow = [
    "automatic-fill",
    "automatic-latency",
    "automatic-flow-properties",
    "navigation-settings",
    "review-answer",
    "review-confirmation",
    "review-readback",
    "required-gap-readiness",
    "control-content",
  ];
  const fields = [
    "field-description",
    "field-numeric",
    "semantic-fields",
    "component-transactions",
    "platform-controls",
    "reader-regressions",
    "automatic-fill",
  ];
  for (const [inputs, suites] of [
    [
      ["fill-navigation", "fill-review", "fill-pass", "platform-navigation"],
      flow,
    ],
    [
      ["review-view", "review-background"],
      [
        "review-confirmation",
        "review-readback",
        "page-review",
        "deferred-review-view",
      ],
    ],
    [["field-context", "field-values", "field-row", "field-commit"], fields],
    [
      ["oracle-controls"],
      [
        "oracle",
        "oracle-startup",
        "oracle-history-flow",
        "component-dispatch",
        "component-transactions",
        "platform-controls",
        "reader-regressions",
      ],
    ],
    [
      ["source/entries/workday-state.js"],
      ["workday-form-commit", "packaged-routing"],
    ],
    [["readers"], ["reader-regressions", "corpus", "corpus-capture"]],
    [
      ["select2-multiple-controls"],
      ["select2-components", "reader-regressions"],
    ],
    [
      ["tests/fixtures/question-types.json"],
      ["greenhouse-pipeline", "answer-routing"],
    ],
    [
      ["tests/fixtures/profile-answer-expectations.json"],
      ["profile-answer-expectations"],
    ],
    [["tests/helpers/readers.mjs"], ["platform-controls", "oracle-startup"]],
  ]) {
    for (const input of inputs) {
      const file = input.includes("/") ? input : "src/custom/" + input + ".js";
      assert(hashes[file], file);
      const files = await updateTests(
        process.cwd(),
        { ...hashes, [file]: "changed" },
        hashes,
      );
      assert.equal(new Set(files).size, files.length);
      if (input === "oracle-controls") {
        for (const test of [
          "adapter-submission-flow",
          "packaged-routing",
          "required-gap-readiness",
          "live-verification-fixes",
        ])
          assert(files.includes("tests/" + test + ".test.mjs"), test);
        for (const test of [
          "application-storage",
          "sign-in-memory",
          "paylocity-upload",
          "workday-account-notices",
        ])
          assert(!files.includes("tests/" + test + ".test.mjs"), test);
      }
      if (input === "fill-navigation") {
        assert(files.includes("tests/workday-submit.test.mjs"));
        assert(files.includes("tests/smartrecruiters-navigation.test.mjs"));
        assert(!files.includes("tests/application-storage.test.mjs"));
      }
      if (input === "fill-review")
        assert(files.includes("tests/review-surface.test.mjs"));
      if (input === "fill-pass")
        assert(files.includes("tests/pipeline-invariants.test.mjs"));
      for (const suite of suites)
        assert(
          files.includes("tests/" + suite + ".test.mjs"),
          file + " → " + suite,
        );
      // The shared panel worker bundles review-background. Unrelated
      // form edits must not pull in its whole test suite.
      assert.equal(
        files.includes("tests/panel-controller.test.mjs"),
        input === "review-background",
        file,
      );
    }
  }
});

test("clean release and local updates select the same union, including renames; uncertain baselines run all", async (t) => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), "jobs-release-tests-"));
  t.after(() => fs.rm(repo, { recursive: true, force: true }));
  const root = path.join(repo, "extensions/speedyapply-local");
  const git = (...args) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "update",
    );
    return git("rev-parse", "HEAD");
  };
  const orig = {
    "src/before.js": "export const a = 1;",
    "src/other.js": "export const b = 2;",
    "tests/renamed.test.mjs": 'read("before")',
    "tests/new-name.test.mjs": 'read("after")',
    "tests/both.test.mjs": 'read("after","other")',
    "tests/unrelated.test.mjs": "",
  };
  for (const [name, data] of Object.entries(orig)) {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, data);
  }
  git("init", "-q");
  const base = commit();
  await fs.rename(
    path.join(root, "src/before.js"),
    path.join(root, "src/after.js"),
  );
  await fs.writeFile(path.join(root, "src/other.js"), "export const b=3;");
  commit();
  const now = {
    ...orig,
    "src/after.js": orig["src/before.js"],
    "src/other.js": "updated",
  };
  delete now["src/before.js"];
  const local = await updateTests(root, now, orig);
  assert.deepEqual(await releaseTests(root, root, now, base), local);
  for (const file of ["renamed", "new-name", "both"])
    assert.equal(
      local.filter((x) => x === "tests/" + file + ".test.mjs").length,
      1,
    );
  assert(!local.includes("tests/unrelated.test.mjs"));
  const all = Object.keys(now)
    .filter((x) => x.endsWith(".test.mjs"))
    .sort();
  for (const bad of ["", "a".repeat(40)])
    assert.deepEqual(await releaseTests(root, root, now, bad), all);
  await fs.writeFile(path.join(root, "src/local.js"), "");
  assert.deepEqual(await releaseTests(root, root, now, base), all);
  assert.deepEqual(
    await updateTests(root, now, { ...now, "package-lock.json": "changed" }),
    all,
  );
});

test("a new or removed dependency reaches short names through re-exports and fixture helpers", async (t) => {
  const f = await packageFixture();
  t.after(f.close);
  const files = {
    "src/reader.js": 'export {read} from "./nested/leaf.js";',
    "tests/helpers/load.mjs": 'loadCustom(["reader"]);',
    "tests/helpers/fixture.mjs": 'import "./load.mjs";',
    "tests/via-helper.test.mjs": 'import "./helpers/fixture.mjs";',
    "tests/other.test.mjs": 'loadCustom(["some-reader"]);',
  };
  const hashes = {};
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(f.root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, text);
    hashes[file] = "same";
  }
  const added = { ...hashes, "src/nested/leaf.js": "added" };
  for (const [current, previous] of [
    [added, hashes],
    [hashes, added],
  ]) {
    const selected = await updateTests(f.root, current, previous);
    assert(selected.includes("tests/via-helper.test.mjs"));
    assert(!selected.includes("tests/other.test.mjs"));
  }
});

test("verification and failed package tests leave dist untouched and clean the tested candidate", async (t) => {
  const f = await packageFixture();
  t.after(f.close);
  const checks = [];
  const opts = options(f, {
    check: async (name, root, candidate, files) => {
      checks.push(name);
      if (name === "test") {
        assert.equal(candidate.stage, path.join(root, ".build-update"));
        assert.deepEqual(files, ["tests/extra.test.mjs"]);
      }
    },
  });
  await fs.writeFile(path.join(f.root, "tests/extra.test.mjs"), "");
  const verified = await updateInstalled({ ...opts, verifyOnly: true });
  assert.equal(verified.verified, true);
  assert.deepEqual(checks, ["typecheck", "format:check", "test"]);
  assert.equal(await f.code("dist"), "old");
  await assert.rejects(
    updateInstalled({
      ...opts,
      check: async (name) => {
        if (name === "smoke") throw Error("package regression");
      },
    }),
    /package regression/,
  );
  assert.equal(await f.code("dist"), "old");
  assert(!(await fs.readdir(f.root)).includes(".build-update"));
});

test("a failed preliminary check never builds or changes the installation", async () => {
  const f = await packageFixture();
  try {
    await assert.rejects(
      updateInstalled(
        options(f, {
          check: async () => {
            throw Error("regression");
          },
          build: async () => {
            assert.fail("must not build");
          },
        }),
      ),
      /regression/,
    );
    assert.equal(await f.code("dist"), "old");
    assert(!(await fs.readdir(f.root)).includes(".build-update.lock"));
  } finally {
    await f.close();
  }
});
test("edits during validation prevent publication", async () => {
  const f = await packageFixture();
  try {
    await assert.rejects(
      updateInstalled(
        options(f, {
          check: async () =>
            fs.writeFile(path.join(f.root, "src/fixture.js"), "in-progress"),
        }),
      ),
      /Source changed during checks/,
    );
    assert.equal(await f.code("dist"), "old");
  } finally {
    await f.close();
  }
});
test("update lock covers validation and rejects a second updater without removing its lock", async () => {
  const f = await packageFixture();
  try {
    let attempted = false;
    await updateInstalled(
      options(f, {
        check: async () => {
          if (attempted) return;
          attempted = true;
          await assert.rejects(
            updateInstalled(options(f)),
            /Another update is running/,
          );
          assert((await fs.readdir(f.root)).includes(".build-update.lock"));
        },
      }),
    );
    assert.equal(await f.code("dist"), "combined");
  } finally {
    await f.close();
  }
});
test("an installation change during checks is preserved and own candidate is cleaned", async () => {
  const f = await packageFixture();
  try {
    await assert.rejects(
      updateInstalled(
        options(f, {
          check: async () => {
            await f.write("dist", "other-publisher");
          },
        }),
      ),
      /installation changed during update/,
    );
    assert.equal(await f.code("dist"), "other-publisher");
    assert(!(await fs.readdir(f.root)).includes(".build-update"));
    assert((await fs.readdir(f.root)).includes(".build-next"));
  } finally {
    await f.close();
  }
});
test("publication failure cleans only this update's candidate and keeps original installation", async () => {
  const f = await packageFixture();
  try {
    await assert.rejects(
      updateInstalled(
        options(f, {
          publish: async () => {
            throw Error("switch unavailable");
          },
        }),
      ),
      /switch unavailable/,
    );
    assert.equal(await f.code("dist"), "old");
    assert(!(await fs.readdir(f.root)).includes(".build-update"));
    assert((await fs.readdir(f.root)).includes(".build-next"));
  } finally {
    await f.close();
  }
});

test("a vocabulary edit during validation prevents publishing stale generated policy", async () => {
  const f = await packageFixture();
  try {
    const vocabulary = path.resolve(
      f.root,
      "../../services/jobs-radar/jobs_radar/answer-vocabulary.json",
    );
    await assert.rejects(
      updateInstalled(
        options(f, {
          check: async () => fs.writeFile(vocabulary, "updated vocabulary"),
        }),
      ),
      /Source changed during checks/,
    );
    assert.equal(await f.code("dist"), "old");
  } finally {
    await f.close();
  }
});

test("edits after the snapshot wait for the next update instead of cancelling this one", async () => {
  const f = await packageFixture();
  const repo = path.resolve(f.root, "../..");
  const copy = repo + "-snapshot";
  const source = path.join(copy, path.relative(repo, f.root));
  let closed = false;
  try {
    const result = await updateInstalled(
      options(f, {
        snapshot: async () => {
          await fs.cp(repo, copy, { recursive: true });
          return { root: source, close: async () => (closed = true) };
        },
        check: async () =>
          fs.writeFile(path.join(f.root, "src/fixture.js"), "in-progress"),
        build: async ({ root }) => {
          const stage = path.join(root, ".build-snapshot");
          await fs.mkdir(stage);
          const sourceHash = await sourceFingerprint(root);
          await fs.writeFile(
            path.join(stage, "manifest.json"),
            JSON.stringify({
              manifest_version: 3,
              key: "same-extension",
              version_name: await runtimeBuildId(root),
            }),
          );
          await fs.writeFile(path.join(stage, "code.js"), "snapshot");
          const receipt = {
            version: 1,
            root: await fs.realpath(root),
            sourceHash,
            buildId: await runtimeBuildId(root),
            baseHash: await installedFingerprint(root),
            packageHash: await packageFingerprint(stage),
            personal: true,
            checks: [],
          };
          await fs.writeFile(
            path.join(stage, receiptName),
            JSON.stringify(receipt),
          );
          return { stage, ...receipt };
        },
      }),
    );
    assert.equal(result.published, true);
    assert.equal(await f.code("dist"), "snapshot");
    assert.equal(
      await fs.readFile(path.join(f.root, "src/fixture.js"), "utf8"),
      "in-progress",
    );
    const receipt = JSON.parse(
      await fs.readFile(path.join(f.root, "dist", receiptName), "utf8"),
    );
    assert.equal(receipt.root, await fs.realpath(f.root));
    assert(closed);
    assert.deepEqual(
      (await fs.readdir(f.root)).filter((name) => name.startsWith(".build-")),
      [".build-next"],
    );
  } finally {
    await fs.rm(copy, { recursive: true, force: true });
    await f.close();
  }
});

test("a snapshot holds tracked and new files, links dependencies and omits ignored files", async () => {
  const repo = await fs.mkdtemp(
    path.join(await fs.realpath(os.tmpdir()), "jobs-snapshot-test-"),
  );
  const write = async (file, text) => {
    await fs.mkdir(path.dirname(path.join(repo, file)), { recursive: true });
    await fs.writeFile(path.join(repo, file), text);
  };
  const extension = "extensions/speedyapply-local";
  try {
    await write(".gitignore", "node_modules/\ndist/\n.qa/\n*.secret\n");
    await write(`${extension}/src/tracked.js`, "tracked");
    await write("services/jobs-radar/config/brand.json", "{}");
    await write("unrelated/outside.txt", "outside");
    const git = (...args) =>
      execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    git("init", "-q");
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "fixture",
    );
    await write(`${extension}/src/tracked.js`, "edited");
    await write(`${extension}/src/new.js`, "new");
    await write(`${extension}/local.secret`, "private");
    await write(`${extension}/node_modules/dep/index.js`, "dependency");
    await write(`${extension}/dist/code.js`, "installed");
    await write(`${extension}/.qa/corpus/pages.json`, "corpus");
    await write(`${extension}/.qa/scratch.json`, "scratch");
    // A linked virtualenv is listed as an untracked file, not ignored.
    await write("environment/bin/python", "interpreter");
    await fs.symlink(
      path.join(repo, "environment"),
      path.join(repo, "services/jobs-radar/.venv"),
    );
    const copy = await snapshotSource(path.join(repo, extension));
    try {
      const read = (file) => fs.readFile(path.join(copy.root, file), "utf8");
      assert.equal(await read("src/tracked.js"), "edited");
      assert.equal(await read("src/new.js"), "new");
      assert.equal(await read("dist/code.js"), "installed");
      assert.equal(
        await read("../../services/jobs-radar/config/brand.json"),
        "{}",
      );
      await assert.rejects(read("local.secret"), { code: "ENOENT" });
      await assert.rejects(read("../../unrelated/outside.txt"), {
        code: "ENOENT",
      });
      assert(
        (await fs.lstat(path.join(copy.root, "node_modules"))).isSymbolicLink(),
      );
      assert.equal(
        await read("../../services/jobs-radar/.venv/bin/python"),
        "interpreter",
      );
      assert.equal(await read(".qa/corpus/pages.json"), "corpus");
      assert(!(await fs.lstat(path.join(copy.root, ".qa"))).isSymbolicLink());
      await assert.rejects(read(".qa/scratch.json"), { code: "ENOENT" });
      await fs.writeFile(path.join(repo, extension, "src/new.js"), "later");
      assert.equal(await read("src/new.js"), "new");
    } finally {
      await copy.close();
    }
    await assert.rejects(fs.access(copy.root), { code: "ENOENT" });
  } finally {
    await fs.rm(repo, { recursive: true, force: true });
  }
});

test("full update checks one candidate once and test edits never change its version", async (t) => {
  const f = await packageFixture();
  t.after(f.close);
  const checks = [];
  let builds = 0;
  const testFile = path.join(f.root, "tests/sample.test.mjs");
  await fs.writeFile(testFile, "first");
  const opts = options(f, {
    full: true,
    build: async () => {
      builds++;
      return f.build();
    },
    check: async (name) => checks.push(name),
  });
  const first = await updateInstalled(opts);
  assert.equal(first.published, true);
  assert.equal(builds, 1);
  assert.deepEqual(checks, ["typecheck", "format:check", "test"]);
  assert.deepEqual(first.testFiles, ["tests/sample.test.mjs"]);
  await fs.writeFile(testFile, "second");
  await fs.writeFile(
    path.join(f.root, "source/ARCHITECTURE.md"),
    "documentation",
  );
  assert.equal(await runtimeBuildId(f.root), first.buildId);
  await fs.writeFile(path.join(f.root, "src/fixture.js"), "change");
  assert.notEqual(await runtimeBuildId(f.root), first.buildId);
});

test("an existing package without a usable baseline runs all tests", async (t) => {
  const f = await packageFixture();
  t.after(f.close);
  const suites = ["tests/related.test.mjs", "tests/unrelated.test.mjs"];
  for (const name of suites) await fs.writeFile(path.join(f.root, name), "");
  const opts = options(f);
  const first = await updateInstalled(opts);
  assert.deepEqual(first.testFiles, suites);
  const receipt = await f.receipt(path.join(f.root, "dist"));
  delete receipt.fileHashes;
  await fs.writeFile(
    path.join(f.root, "dist", receiptName),
    JSON.stringify(receipt),
  );
  await fs.writeFile(path.join(f.root, "src/fixture.js"), "new logic");
  assert.deepEqual((await updateInstalled(opts)).testFiles, suites);
});

test("an upgrade keeps the installed test baseline across a build ID change", async (t) => {
  const f = await packageFixture();
  t.after(f.close);
  const name = "tests/reader.test.mjs";
  await fs.writeFile(path.join(f.root, name), 'import "../src/fixture.js";');
  const old = await updateInstalled(options(f));
  const oldReceipt = await f.receipt(path.join(f.root, "dist"));
  await fs.writeFile(path.join(f.root, "src/fixture.js"), "new logic");
  const current = {};
  await sourceFingerprint(f.root, fs, current);
  const updated = await updateInstalled(options(f));
  assert.notEqual(updated.buildId, old.buildId);
  assert(updated.testFiles.includes(name));
  assert.deepEqual(
    updated.testFiles,
    await updateTests(f.root, current, oldReceipt.fileHashes),
  );
});
