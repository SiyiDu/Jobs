import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { generateContracts } from "./generate-contracts.mjs";
import { buildPackage } from "./build.mjs";
import { publishPackage } from "./publish-package.mjs";
import { acquireUpdateLock } from "./update-lock.mjs";
import {
  sourceFingerprint,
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
    for (const file of new Set(stdout.split("\0").filter(Boolean))) {
      if (linked(file)) continue;
      const target = path.join(copy, file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      // A tracked file deleted from the working tree stays absent here too.
      await fs.copyFile(path.join(repo, file), target).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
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
    return { root: path.join(copy, relative), close };
  } catch (error) {
    await close();
    throw error;
  }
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
function run(args, cwd = root) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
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
async function check(name, cwd = root) {
  console.log(`Checking ${name}...`);
  if (name === "test") {
    const files = (await fs.readdir(path.join(cwd, "tests")))
      .filter((file) => file.endsWith(".test.mjs"))
      .sort();
    // Keep Node's default unless local CPU contention requires fewer workers.
    const concurrency = process.env.JOBS_UPDATE_TEST_CONCURRENCY;
    if (concurrency && !/^[1-9]\d*$/.test(concurrency))
      throw Error("JOBS_UPDATE_TEST_CONCURRENCY must be a positive integer");
    await run(
      [
        "--test",
        ...(concurrency ? [`--test-concurrency=${concurrency}`] : []),
        ...files.map((file) => `tests/${file}`),
      ],
      cwd,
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
  else if (name === "check:structure")
    await run(["scripts/check-source-size.mjs"], cwd);
  else throw Error(`Unknown check: ${name}`);
}

// Injectable operations let tests exercise failures without touching real dist.
export async function updateInstalled(options = {}) {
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
    copy = await snapshot(directory);
    const source = copy.root;
    const sourceHash = await sourceFingerprint(source);
    const baseHash = await installedFingerprint(directory);
    for (const name of requiredChecks) {
      await runCheck(name, source);
      if ((await sourceFingerprint(source)) !== sourceHash)
        throw Error(
          "Source changed during checks; rerun npm run update after edits settle",
        );
    }
    const built = await build({ personal: true, root: source });
    candidate = { ...built, stage: await adopt(directory, built.stage) };
    if (candidate.sourceHash !== sourceHash || candidate.baseHash !== baseHash)
      throw Error(
        "Source or installation changed during update; rerun npm run update",
      );
    const receiptPath = path.join(candidate.stage, receiptName);
    const receipt = JSON.parse(await fs.readFile(receiptPath, "utf8"));
    receipt.root = await fs.realpath(directory);
    receipt.checks = requiredChecks;
    await fs.writeFile(receiptPath, JSON.stringify(receipt, null, 2) + "\n");
    const result = await publish(directory, candidate.stage, fs, source);
    return {
      ...result,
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
      }
    }
  }
}
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  try {
    console.log(JSON.stringify(await updateInstalled()));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
