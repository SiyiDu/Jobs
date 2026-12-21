import test from "node:test";
import assert from "node:assert/strict";
import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { leverLocationFixture } from "./helpers/lever-location-fixture.mjs";

const answer = "Example City, Example Region";

test("Lever waits for the new query instead of clicking an old candidate", async () => {
  const f = leverLocationFixture();
  try {
    f.show([{ name: answer, id: "stale" }]);
    assert(await chooseAnswer(f.input, answer, { timeout: 100 }));
    assert.equal(JSON.parse(f.backing.value).id, "fresh");
    assert.equal(f.requests.length, 1);
    assert.equal(f.selections.length, 1);
    assert.equal(f.selections[0].id, "fresh");
  } finally {
    f.close();
  }
});

test("Lever closing its dropdown without saving a location is not a successful write", async () => {
  const f = leverLocationFixture({ commit: false });
  try {
    assert.equal(await chooseAnswer(f.input, answer, { timeout: 100 }), null);
    assert.equal(f.reader.scan()[0].public.filled, false);
    assert.equal(f.reader.state().ready, false);
    assert.equal(f.selections.length, 1);
  } finally {
    f.close();
  }
});
