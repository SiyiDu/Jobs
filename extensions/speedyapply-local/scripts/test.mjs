// Share a disposable bundle across the full suite. Never replace Chrome's dist.
import { spawnSync } from "node:child_process";
import { buildPackage } from "./build.mjs";
import fs from "node:fs/promises";

const { stage } = await buildPackage();
try {
  const result = spawnSync(
    process.execPath,
    ["--test", "--test-concurrency=2", "tests/*.test.mjs"],
    {
      stdio: "inherit",
      env: { ...process.env, JOBS_ROUTING_PACKAGE_DIR: stage },
    },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await fs.rm(stage, { recursive: true, force: true });
}
