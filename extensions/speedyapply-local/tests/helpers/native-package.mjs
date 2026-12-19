import { buildPackage } from "../../scripts/build.mjs";
import { after } from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discardCandidate } from "../../scripts/package-state.mjs";
let pending;
export async function nativePackage() {
  const stage = process.env.JOBS_ROUTING_PACKAGE_DIR;
  if (!stage) return (pending ||= buildPackage());
  const manifest = JSON.parse(
    await fs.readFile(path.join(stage, "manifest.json"), "utf8"),
  );
  return { stage, buildId: manifest.version_name };
}
after(async () => {
  if (!pending) return;
  const candidate = await pending.catch(() => null);
  if (candidate)
    await discardCandidate(
      fileURLToPath(new URL("../../", import.meta.url)),
      candidate.stage,
    );
});
