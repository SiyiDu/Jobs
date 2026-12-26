import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

import { createHash } from "node:crypto";

import { nativePackage } from "./helpers/native-package.mjs";
test("the packaged extension keeps its identity and read-only Gmail access", async () => {
  const result = await nativePackage(),
    manifest = JSON.parse(
      await fs.readFile(result.stage + "/manifest.json", "utf8"),
    );
  const id = [
    ...createHash("sha256")
      .update(Buffer.from(manifest.key, "base64"))
      .digest("hex")
      .slice(0, 32),
  ]
    .map((c) => String.fromCharCode(97 + parseInt(c, 16)))
    .join("");
  assert.equal(id, "ccohapahbamkcbgkpegidkpknoeikiko");
  assert.equal(manifest.update_url, undefined);
  assert.deepEqual(manifest.permissions, [
    "identity",
    "storage",
    "unlimitedStorage",
    "tabs",
    "tabGroups",
    "webNavigation",
    "alarms",
    "scripting",
    "sidePanel",
    "webRequest",
  ]);
  assert.deepEqual(manifest.oauth2.scopes, [
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/pubsub",
  ]);
});
