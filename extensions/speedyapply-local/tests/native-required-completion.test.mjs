import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readWithDependencies } from "./helpers/runtime-source.mjs";

const code = await readWithDependencies(
  new URL("../src/custom/control-fields.js", import.meta.url),
  "utf8",
);

test("untouched native required controls report missing answers while real validation errors remain blocking", (t) => {
  const w = new JSDOM(
    `<form>
      <label>Contact email<input id="email" type="email" required></label>
      <label>Project description<textarea required></textarea></label>
      <label>Institution<select required><option value="">Select...</option><option value="fixture">Fixture institution</option></select></label>
      <fieldset><legend>Schedule</legend><label><input type="radio" name="schedule" value="a" required>Morning</label><label><input type="radio" name="schedule" value="b" required>Afternoon</label></fieldset>
      <label><input type="checkbox" required>Agree to terms</label>
      <label>Quantity<input id="number" type="number" required></label>
    </form>`,
    { url: "https://fixture.test/apply", runScripts: "outside-only" },
  ).window;
  t.after(() => w.close());
  w.eval(code);
  const root = w.document.querySelector("form");
  const reader = w.JobsControlFields.create(w.document, () => root);
  let invalidEvents = 0;
  root.addEventListener("invalid", () => invalidEvents++, true);
  const rows = reader.scan();
  assert.equal(rows.length, 6);
  for (const row of rows) {
    assert.equal(row.public.invalid, false, row.public.question);
    assert.equal(row.public.completion, "required-empty", row.public.question);
    assert.equal(w.JobsControlFields.blocksCompletion(row.public), true);
  }
  assert.equal(reader.state().ready, false);
  assert.equal(reader.state().phase, "complete-required");
  const email = root.querySelector("#email");
  const emailRow = () => reader.scan().find((row) => row.node === email).public;
  email.value = "invalid-address";
  assert.equal(emailRow().completion, "invalid");
  email.value = "";
  email.setCustomValidity("Site-specific rejection");
  assert.equal(emailRow().completion, "invalid");
  email.setCustomValidity("");
  email.setAttribute("aria-invalid", "true");
  assert.equal(emailRow().completion, "invalid");
  email.removeAttribute("aria-invalid");
  assert.equal(emailRow().completion, "required-empty");
  // A number control can expose an empty value while retaining bad input.
  Object.defineProperty(root.querySelector("#number"), "validity", {
    value: { valid: false, valueMissing: true, badInput: true },
  });
  assert.equal(
    reader.scan().find((row) => row.node.id === "number").public.completion,
    "invalid",
  );
  assert.equal(
    invalidEvents,
    0,
    "observation must not trigger website validation",
  );
});
