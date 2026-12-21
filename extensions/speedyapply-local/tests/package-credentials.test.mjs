import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPackage } from "../scripts/build.mjs";

test("personal installation builds without opening the private credential store", async (t) => {
  const read = fs.readFile;
  t.mock.method(fs, "readFile", (file, ...args) => {
    const name = file instanceof URL ? fileURLToPath(file) : String(file);
    assert(
      !name.split(path.sep).includes(".private"),
      "Pairing credentials must never enter a build",
    );
    return read(file, ...args);
  });
  const { stage } = await buildPackage();
  t.after(() => fs.rm(stage, { recursive: true, force: true }));
  const worker = await read(
    path.join(stage, "source/entries/background.js"),
    "utf8",
  );
  assert(!worker.includes("JobsPrivateConnection"));
});
