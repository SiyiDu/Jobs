import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

// Builds and source-based regressions share these generated modules. Readers
// must see the old or new complete file, never a truncated write in progress.
export async function writeGenerated(url, text) {
  const target = fileURLToPath(url);
  const previous = await fs.readFile(target, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (previous === text) return false;
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, text, { flag: "wx" });
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return true;
}
