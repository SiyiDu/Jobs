import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { generateContracts } from "./generate-contracts.mjs";
import { buildPackage } from "./build.mjs";
import { publishPackage } from "./publish-package.mjs";
import { affectedTests } from "./test-selection.mjs";
import { acquireUpdateLock } from "./update-lock.mjs";
import {
  fingerprint,
  sourceFingerprint,
  runtimeBuildId,
  installedFingerprint,
  receiptName,
  requiredChecks,
  discardCandidate,
} from "./package-state.mjs";

const root = path.resolve(import.meta.dirname, "..");
const execute = promisify(execFile);
export async function assertPrimaryCheckout(directory) {
  const { stdout } = await execute(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: directory },
  );
  const primary = path.join(
    path.dirname(stdout.trim()),
    "extensions",
    "speedyapply-local",
  );
  if ((await fs.realpath(directory)) !== (await fs.realpath(primary)))
    throw Error(
      "Integrate worktree changes into the primary checkout before npm run update",
    );
}
// Checks and the build use a copy of the working tree taken at the start, so
// edits from other sessions wait for the next update instead of cancelling
// this one. Dependencies, the service virtualenv and the private corpus are
// linked, not copied; ignored files never enter the copy. Test scratch stays
// in the copy's own .qa, so fixture paths resolve inside the copy.
const snapshotPaths = ["extensions/speedyapply-local", "services/jobs-radar"];
const snapshotLinks = [
  "extensions/speedyapply-local/node_modules",
  "extensions/speedyapply-local/.qa/corpus",
  "services/jobs-radar/.venv",
  "services/jobs-radar/web/node_modules",
];
export async function snapshotSource(directory) {
  const { stdout: top } = await execute(
    "git",
    ["rev-parse", "--show-toplevel"],
    {
      cwd: directory,
    },
  );
  const repo = await fs.realpath(top.trim());
  const copy = await fs.mkdtemp(
    path.join(await fs.realpath(os.tmpdir()), "jobs-update-"),
  );
  const close = () => fs.rm(copy, { recursive: true, force: true });
  try {
    const { stdout } = await execute(
      "git",
      ["ls-files", "-z", "-co", "--exclude-standard", "--", ...snapshotPaths],
      { cwd: repo, maxBuffer: 64 * 1024 * 1024 },
    );
    // A linked dependency is itself a link in some checkouts, which ignore
    // rules written for directories do not exclude.
    const linked = (file) =>
      snapshotLinks.some(
        (link) => file === link || file.startsWith(link + "/"),
      );
    const files = [];
    for (const file of new Set(stdout.split("\0").filter(Boolean))) {
      if (linked(file)) continue;
      const target = path.join(copy, file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      // A tracked file deleted from the working tree stays absent here too.
      try {
        await fs.copyFile(path.join(repo, file), target);
        files.push(file);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    for (const link of snapshotLinks) {
      if (!(await fs.lstat(path.join(repo, link)).catch(() => null))) continue;
      await fs.mkdir(path.dirname(path.join(copy, link)), { recursive: true });
      await fs.symlink(path.join(repo, link), path.join(copy, link));
    }
    const relative = path.relative(repo, await fs.realpath(directory));
    // The copied installation gives the candidate the same base fingerprint.
    const installed = path.join(directory, "dist");
    if (await fs.lstat(installed).catch(() => null))
      await fs.cp(installed, path.join(copy, relative, "dist"), {
        recursive: true,
      });
    return { root: path.join(copy, relative), close, files };
  } catch (error) {
    await close();
    throw error;
  }
}
// Tests also read service fixtures outside the build inputs. Compare the
// snapshot inputs and linked markers, never just HEAD or dist's ID.
async function verificationKey({ root, files }) {
  if (!files) return null;
  const hash = createHash("sha256");
  hash.update(
    JSON.stringify([
      process.version,
      process.platform,
      process.arch,
      process.env.JOBS_TEST_PYTHON,
      process.env.JOBS_PERF_BASELINE,
    ]),
  );
  // The operation policy is a runtime input even though it uses Markdown.
  const inputs = files.filter(
    (file) =>
      !file.endsWith(".md") ||
      file === "services/jobs-radar/config/operation-policy.md",
  );
  hash.update(await fingerprint(path.resolve(root, "../.."), inputs.sort()));
  for (const file of [
    "node_modules/.package-lock.json",
    "../../services/jobs-radar/web/node_modules/.package-lock.json",
    "../../services/jobs-radar/.venv/pyvenv.cfg",
    ".qa/corpus/pages.json",
  ]) {
    try {
      hash.update(await fingerprint(root, [file]));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (file === "node_modules/.package-lock.json") return null;
    }
  }
  return hash.digest("hex");
}

async function installedReceipt(directory, baseHash) {
  if (!baseHash) return;
  try {
    const saved = JSON.parse(
      await fs.readFile(path.join(directory, "dist", receiptName), "utf8"),
    );
    if (
      saved?.version === 1 &&
      saved.root === (await fs.realpath(directory)) &&
      saved.personal === true &&
      typeof saved.sourceHash === "string" &&
      // This receipt describes the installed package, not the proposed source.
      // Its file hashes remain the selection baseline when business code changes.
      /^[a-f0-9]{16}$/.test(saved.buildId) &&
      saved.buildId ===
        JSON.parse(
          await fs.readFile(
            path.join(directory, "dist", "manifest.json"),
            "utf8",
          ),
        ).version_name &&
      saved.packageHash === baseHash &&
      Array.isArray(saved.checks) &&
      requiredChecks.every((name) => saved.checks.includes(name))
    )
      return saved;
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return;
    throw error;
  }
}
// Local updates always exercise the actual package and critical application
// boundaries. Add affected tests when there is an installed snapshot to compare.
const smokeTests = [
  "module-contracts",
  "source",
  "tab-profiles",
  "submission-guard",
  "receipt-proof",
  "corpus-private",
  "update-package",
  "publish-package",
].map((name) => `tests/${name}.test.mjs`);

const allTests = (current) =>
  Object.keys(current)
    .filter((file) => /^tests\/[^/]+\.test\.mjs$/.test(file))
    .sort();

async function selectTests(root, current, changed) {
  // Package layout and shared inputs can change what every fixture runs.
  if (
    changed.some(
      (file) =>
        file.startsWith("../") ||
        /^(?:package(?:-lock)?\.json|src\/manifest\.json|scripts\/(?:build|build-popup|generate-contracts)\.mjs)$/.test(
          file,
        ),
    )
  )
    return allTests(current);
  const selected = new Set(smokeTests);
  for (const file of await affectedTests(root, current, changed))
    selected.add(file);
  return [...selected].sort();
}

export async function updateTests(root, current, previous) {
  if (!previous) return [...smokeTests];
  const changed = [
    ...new Set([...Object.keys(current), ...Object.keys(previous)]),
  ].filter((file) => current[file] !== previous[file]);
  return selectTests(root, current, changed);
}

// An ephemeral runner has no local installation. Compare the clean main
// checkout to the last published extension, including both sides of renames.
export async function releaseTests(directory, source, current, base) {
  const git = async (...args) =>
    (
      await execute("git", args, {
        cwd: directory,
        maxBuffer: 16 * 1024 * 1024,
      })
    ).stdout;
  if (!/^[0-9a-f]{40}$/.test(base)) return allTests(current);
  let changed;
  try {
    await git("merge-base", "--is-ancestor", base, "HEAD");
    if (await git("status", "--porcelain", "--untracked-files=normal"))
      return allTests(current);
    const prefix = (await git("rev-parse", "--show-prefix")).trim();
    const diff = await git(
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      base,
      "HEAD",
    );
    changed = diff
      .split("\0")
      .filter(Boolean)
      .map((file) => path.posix.relative(prefix, file))
      .filter(
        (file) => !file.startsWith("../") || Object.hasOwn(current, file),
      );
  } catch {
    return allTests(current);
  }
  return selectTests(source, current, changed);
}
// A snapshot is built by its own scripts, so generated modules and every
// module-relative input come from the copy rather than the working tree.
async function buildFrom({ personal, root: source }) {
  if ((await fs.realpath(source)) === (await fs.realpath(root)))
    return buildPackage({ personal });
  const { stdout } = await execute(
    process.execPath,
    [
      path.join(source, "scripts/build.mjs"),
      ...(personal ? ["--personal"] : []),
    ],
    { cwd: source, maxBuffer: 16 * 1024 * 1024 },
  );
  return JSON.parse(stdout.trim().split("\n").at(-1));
}
// publishPackage accepts only a candidate directly inside the installation root.
async function adopt(directory, stage) {
  if (path.dirname(await fs.realpath(stage)) === (await fs.realpath(directory)))
    return stage;
  const target = await fs.mkdtemp(path.join(directory, ".build-"));
  await fs.rmdir(target);
  try {
    await fs.rename(stage, target);
  } catch (error) {
    if (error.code !== "EXDEV") throw error;
    await fs.cp(stage, target, { recursive: true });
  }
  return target;
}
function run(args, cwd = root, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env,
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      code === 0
        ? resolve()
        : reject(
            Error(
              `Check failed (${signal || code}); installed extension unchanged`,
            ),
          ),
    );
  });
}
async function check(name, cwd, candidate, files) {
  console.log(`Checking ${name}...`);
  if (name === "smoke" || name === "test") {
    const concurrency = process.env.JOBS_UPDATE_TEST_CONCURRENCY || "2";
    if (!/^[1-9]\d*$/.test(concurrency))
      throw Error("JOBS_UPDATE_TEST_CONCURRENCY must be a positive integer");
    console.log(`${files.length} test files, concurrency ${concurrency}`);
    await run(
      [
        "--test",
        `--test-concurrency=${concurrency}`,
        "--test-reporter=dot",
        ...files,
      ],
      cwd,
      { ...process.env, JOBS_ROUTING_PACKAGE_DIR: candidate.stage },
    );
  } else if (name === "typecheck")
    await run(
      ["node_modules/typescript/bin/tsc", "--project", "jsconfig.json"],
      cwd,
    );
  else if (name === "format:check")
    await run(
      [
        "node_modules/prettier/bin/prettier.cjs",
        "--check",
        "source",
        "src/custom",
        "scripts",
        "tests",
      ],
      cwd,
    );
  else throw Error(`Unknown check: ${name}`);
}

// Injectable operations let tests exercise failures without touching real dist.
export async function updateInstalled(options = {}) {
  const timingsMs = {};
  const started = performance.now();
  let last = started;
  function mark(name) {
    const now = performance.now();
    timingsMs[name] = Math.round(now - last);
    last = now;
  }
  const directory = options.root || root;
  const primary = options.assertPrimary || assertPrimaryCheckout;
  const generate = options.generate || generateContracts;
  const snapshot = options.snapshot || snapshotSource;
  const build = options.build || buildFrom;
  const runCheck = options.check || check;
  const publish = options.publish || publishPackage;
  await primary(directory);
  const lockPath = path.join(directory, ".build-update.lock");
  const lock = await acquireUpdateLock(lockPath);
  let candidate, copy;
  try {
    await generate();
    mark("prepare");
    copy = await snapshot(directory);
    mark("snapshot");
    const source = copy.root;
    const fileHashes = {};
    const sourceHash = await sourceFingerprint(source, fs, fileHashes);
    const baseHash = await installedFingerprint(directory);
    const saved = await installedReceipt(directory, baseHash);
    const key = await verificationKey(copy);
    mark("fingerprints");
    if (
      !options.verifyOnly &&
      !options.full &&
      !options.force &&
      key &&
      saved?.verificationKey === key &&
      saved.sourceHash === sourceHash &&
      saved.buildId === (await runtimeBuildId(source))
    )
      return {
        buildId: saved.buildId,
        published: false,
        unchanged: true,
        timingsMs,
      };
    const full = options.verifyOnly || options.full;
    const checks = full
      ? ["typecheck", "format:check", "test"]
      : requiredChecks;
    // An existing package with no trustworthy comparison cannot tell us
    // which suites are safe to omit. Only a first install starts with smoke.
    let files;
    if (full || (baseHash && !saved?.fileHashes?.["package.json"]))
      files = allTests(fileHashes);
    else if (!baseHash && options.since !== undefined) {
      files = await releaseTests(directory, source, fileHashes, options.since);
    } else files = await updateTests(source, fileHashes, saved?.fileHashes);
    for (const name of checks) {
      if (name === "smoke" || name === "test") {
        // Package tests in separate Node processes share this exact build.
        const built = await build({ personal: true, root: source });
        candidate = { ...built, stage: await adopt(directory, built.stage) };
        if (
          candidate.sourceHash !== sourceHash ||
          candidate.baseHash !== baseHash
        )
          throw Error(
            "Source or installation changed during update; rerun npm run update",
          );
        mark("build");
      }
      await runCheck(name, source, candidate, files);
      if ((await sourceFingerprint(source)) !== sourceHash)
        throw Error(
          "Source changed during checks; rerun npm run update after edits settle",
        );
      mark(name);
    }
    if (options.verifyOnly)
      return {
        verified: true,
        published: false,
        testFiles: files.length,
        timingsMs,
      };
    const receiptPath = path.join(candidate.stage, receiptName);
    const receipt = JSON.parse(await fs.readFile(receiptPath, "utf8"));
    receipt.root = await fs.realpath(directory);
    // The full run includes every smoke file. Keep the existing installer contract.
    receipt.checks = full ? [...requiredChecks, "test"] : checks;
    receipt.testFiles = files;
    receipt.fileHashes = fileHashes;
    receipt.verificationKey = key;
    await fs.writeFile(receiptPath, JSON.stringify(receipt, null, 2) + "\n");
    const result = await publish(directory, candidate.stage, fs, source);
    mark("publish");
    return {
      ...result,
      testFiles: files,
      timingsMs,
      buildId: candidate.buildId,
      published: true,
      browserReloadRequired: true,
    };
  } finally {
    try {
      if (candidate) await discardCandidate(directory, candidate.stage);
    } finally {
      try {
        await copy?.close();
      } finally {
        await lock.close();
        await fs.unlink(lockPath);
        mark("cleanup");
        timingsMs.total = Math.round(performance.now() - started);
      }
    }
  }
}
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  try {
    // Children inherit the lower priority. Some sandboxes deny setpriority.
    try {
      os.setPriority(
        Math.max(os.getPriority(), os.constants.priority.PRIORITY_BELOW_NORMAL),
      );
    } catch (error) {
      if (!["EPERM", "EACCES"].includes(error.info?.code)) throw error;
    }
    process.env.GOMAXPROCS ||= "2";
    console.log(
      JSON.stringify(
        await updateInstalled({
          since: process.argv
            .find((arg) => arg.startsWith("--since="))
            ?.slice("--since=".length),
          verifyOnly: process.argv.includes("--verify"),
          full: process.argv.includes("--full"),
          force:
            process.argv.includes("--force") ||
            Boolean(
              process.env.JOBS_TEST_PYTHON || process.env.JOBS_PERF_BASELINE,
            ),
        }),
      ),
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
