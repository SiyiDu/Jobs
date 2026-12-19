import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

export const receiptName = ".build-receipt.json";
export const requiredChecks = ["typecheck", "format:check", "smoke"];
// Include generators and their authoritative inputs, not only emitted JS.
export const sourceInputs = [
  "source",
  "src",
  "scripts",
  "tests",
  "package.json",
  "package-lock.json",
  "jsconfig.json",
  "../../services/jobs-radar/config/brand.json",
  "../../services/jobs-radar/scripts/build-profile-contract.mjs",
  "../../services/jobs-radar/scripts/write-generated.mjs",
  "../../services/jobs-radar/scripts/build-response-contract.mjs",
  "../../services/jobs-radar/contracts/management-documents.js",
  "../../services/jobs-radar/contracts/stable-json.js",
  "../../services/jobs-radar/contracts/client-headers.js",
  "../../services/jobs-radar/contracts/profile-runtime.js",
  "../../services/jobs-radar/contracts/response-contract.js",
  ...[
    "profile.schema",
    "answer-policy",
    "answer-vocabulary",
    "question-types",
    "saved_response_contract",
    "job_match_rules",
    "field_outcome",
  ].map((name) => `../../services/jobs-radar/jobs_radar/${name}.json`),
];

export async function fingerprint(
  root,
  inputs,
  io = fs,
  exclude = [],
  fileHashes,
) {
  const hash = createHash("sha256");
  async function visit(relative) {
    if (exclude.includes(relative)) return;
    const file = path.resolve(root, relative);
    const stat = await io.lstat(file);
    if (stat.isSymbolicLink())
      throw Error("Package inputs may not use symlinks");
    if (stat.isDirectory()) {
      for (const name of (await io.readdir(file)).sort())
        await visit(relative === "." ? name : `${relative}/${name}`);
    } else if (stat.isFile()) {
      const content = await io.readFile(file);
      if (fileHashes)
        fileHashes[relative] = createHash("sha256")
          .update(content)
          .digest("hex");
      hash.update(JSON.stringify([relative, content.length]));
      hash.update(content);
    } else throw Error("Unsupported package input");
  }
  for (const input of inputs) await visit(input);
  return hash.digest("hex");
}

const documentation = ["source/ARCHITECTURE.md", "source/REPRODUCTION.md"];
export const sourceFingerprint = (root, io = fs, fileHashes) =>
  fingerprint(root, sourceInputs, io, documentation, fileHashes);
// The receipt must still detect stale tests, even though the browser
// does not ship them. Keep only runtime and build inputs in version_name.
export async function runtimeBuildId(root, io = fs) {
  return (
    await fingerprint(root, sourceInputs, io, [
      "tests",
      "jsconfig.json",
      ...documentation,
    ])
  ).slice(0, 16);
}
export const packageFingerprint = (directory, io = fs) =>
  fingerprint(directory, ["."], io, [receiptName]);
export async function installedFingerprint(root, io = fs) {
  const directory = path.join(root, "dist");
  try {
    await io.lstat(directory);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  return packageFingerprint(directory, io);
}

// Remove only the caller's own candidate; never sweep another agent's work.
export async function discardCandidate(root, candidate) {
  root = await fs.realpath(root);
  const resolved = await fs.realpath(candidate).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!resolved) return;
  if (
    path.dirname(resolved) !== root ||
    !path.basename(resolved).startsWith(".build-")
  )
    throw Error("Unsafe candidate cleanup path");
  if ((await fs.lstat(candidate)).isSymbolicLink())
    throw Error("Unsafe candidate link");
  await fs.rm(resolved, { recursive: true });
}
