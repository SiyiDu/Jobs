import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { writeGenerated } from "../../../services/jobs-radar/scripts/write-generated.mjs";

test("parallel builds leave complete generated modules available to readers", async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "jobs-generated-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const url = pathToFileURL(path.join(folder, "contract.js"));
  const versions = ["a", "b"].map(
    (letter) => `export const value = "${letter.repeat(200000)}";\n`,
  );
  await writeGenerated(url, versions[0]);
  const before = await fs.stat(url);
  assert.equal(await writeGenerated(url, versions[0]), false);
  const after = await fs.stat(url);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
  let running = true,
    reads = 0;
  const reader = (async () => {
    while (running) {
      assert(
        versions.includes(await fs.readFile(url, "utf8")),
        "reader received an incomplete generated module",
      );
      reads++;
    }
  })();
  try {
    for (let i = 0; i < 30; i++)
      await Promise.all(versions.map((text) => writeGenerated(url, text)));
  } finally {
    running = false;
    await reader;
  }
  assert(reads > 0);
  assert.deepEqual(await fs.readdir(folder), ["contract.js"]);
});
