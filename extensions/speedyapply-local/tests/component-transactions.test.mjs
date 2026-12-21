import { JobsControlFields } from "../src/custom/control-fields.js";
import { observeControls } from "../src/custom/control-observations.js";

import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

for (const name of ["", "day[]"])
  test(
    "independent checks keep their own booleans with " +
      (name ? "a shared name" : "no name"),
    async () => {
      const dom = new JSDOM(
        `<fieldset><legend>Available days</legend><label>Monday<input name="${name}" type="checkbox"></label><label>Tuesday<input name="${name}" type="checkbox" checked></label></fieldset>`,
        { url: "https://fixture.invalid" },
      );
      try {
        const w = dom.window,
          traces = [];
        observeControls({
          trace: (_node, entry) => traces.push(entry),
          note() {},
        });
        const reader = JobsControlFields.create(w.document, () => w.document, {
          write: true,
        });
        const [monday, tuesday] = reader.scan();
        await reader.apply(monday, true);
        assert.equal(monday.node.checked, true);
        assert.equal(tuesday.node.checked, true);
        assert.equal(
          await JobsControlFields.chooseSpec(
            monday.node,
            JobsControlFields.literalSpec(monday.node, false),
          ),
          null,
        );
        assert.equal(monday.node.checked, true);
        assert.equal(traces.at(-1).result, "preserved-existing");
        await reader.apply(reader.scan()[0], false, () => true, {
          replace: true,
        });
        assert.equal(monday.node.checked, false);
        assert.equal(tuesday.node.checked, true);
        assert.equal(traces.at(-1).result, "committed");
      } finally {
        observeControls(undefined);
        dom.window.close();
      }
    },
  );
