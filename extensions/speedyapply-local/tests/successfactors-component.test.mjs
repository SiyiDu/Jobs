import { chooseAnswer } from "./helpers/choose-answer.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { successfactorsFixture as fixture } from "./helpers/successfactors-fixture.mjs";

const fillers = (count = 100) =>
  Array.from({ length: count }, (_, index) => `Other ${index}`);
const plain = (value) => JSON.parse(JSON.stringify(value));

test("the common writer requires a unique exact label across pages", async () => {
  const f = fixture({
    pages: [["Northern California", "California", "No Selection"]],
  });
  try {
    f.input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") f.doc.getElementById("popup").hidden = true;
    });
    f.input.addEventListener("click", () => {
      f.doc.getElementById("popup").hidden = false;
    });
    const row = f.reader.scan()[0];
    assert.equal(row.public.component, "successfactors-paged");
    assert.equal(row.public.type, "combobox");
    assert.deepEqual(plain(await f.reader.readOptions(row)), [
      { value: "Northern California", label: "Northern California" },
      { value: "California", label: "California" },
    ]);
    assert.equal(f.doc.getElementById("popup").hidden, true);
    await f.reader.apply(row, "California");
    assert.equal(f.input.value, "California");
    assert.equal(f.reader.scan()[0].public.filled, true);
    assert.deepEqual(
      f.events.filter((event) => event.startsWith("option:click")),
      ["option:click:California"],
    );
  } finally {
    f.close();
  }
  const ambiguous = fixture({
    pages: [["California", ...fillers(99)], ["California"]],
  });
  try {
    assert.equal(await chooseAnswer(ambiguous.input, "California"), null);
    assert.equal(ambiguous.input.value, "");
    assert.equal(
      ambiguous.events.some((event) => event.startsWith("option:click")),
      false,
    );
  } finally {
    ambiguous.close();
  }
});

test("later-page cancellation, replacement, question drift and concurrent editing never select", async () => {
  for (const change of ["cancel", "replace", "question", "edit"]) {
    const f = fixture({ pages: [fillers(), ["California"]], delay: 35 });
    let proceed = true;
    try {
      const pending = chooseAnswer(f.input, "California", {
        canProceed: () => proceed,
        timeout: 100,
      });
      await new Promise((resolve) => f.window.setTimeout(resolve, 5));
      if (change === "cancel") proceed = false;
      if (change === "replace") f.input.replaceWith(f.input.cloneNode());
      if (change === "question")
        f.doc.querySelector("label").textContent = "Other question";
      if (change === "edit") {
        f.input.value = "Human search";
        f.input.dispatchEvent(new f.window.Event("input", { bubbles: true }));
      }
      assert.equal(await pending, null);
      assert.equal(
        f.events.some((event) => event.startsWith("option:click")),
        false,
      );
      if (change === "edit") assert.equal(f.input.value, "Human search");
    } finally {
      f.close();
    }
  }
});
