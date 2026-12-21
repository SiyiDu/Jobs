import { chooseAnswer } from "./helpers/choose-answer.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { icimsFixture } from "./helpers/icims-fixture.mjs";

test("reusing the same nodes for a different question cancels choose, common apply, and candidate reads", async () => {
  for (const operation of ["choose", "apply", "readOptions"]) {
    const h = icimsFixture({ labels: [], searchedLabels: null });
    try {
      const reader = h.w.JobsControlFields.create(h.doc, () => h.doc, {
        write: true,
      });
      const row = reader.scan().find((row) => row.node === h.trigger);
      const pending =
        operation === "choose"
          ? chooseAnswer(h.trigger, "California")
          : operation === "readOptions"
            ? h.api.readOptions(h.trigger, () => true, { answer: "California" })
            : reader
                .apply(row, "California", () => true)
                .then(
                  () => "accepted",
                  (error) => error,
                );
      await new Promise((resolve) => h.w.setTimeout(resolve, 12));
      h.doc.querySelector('label[for="state"]').textContent =
        "Previous residence";
      const traceAtChange = h.trace.length;
      h.options(["California"]);
      const result = await pending;
      if (operation === "choose") assert.equal(result, null);
      else if (operation === "readOptions") assert.equal(result.length, 0);
      else assert.match(result.message, /not committed/);
      assert.equal(h.api.value(h.trigger), "");
      assert.equal(h.api.cachedOptions(h.trigger), undefined);
      assert.equal(
        h.trace.length,
        traceAtChange,
        "No option click or search cleanup may operate on the replacement question",
      );
    } finally {
      h.close();
    }
  }
});
