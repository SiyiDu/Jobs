import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { legacySelectFixture as fixture } from "./helpers/legacy-select-fixtures.mjs";

test("an exact highlighted suggestion is still a draft until the combobox commits it", async (t) => {
  const label = "Boston, Massachusetts, United States";
  const f = fixture("ashby", { options: [label], committed: false });
  t.after(() => f.close());
  f.input.addEventListener("input", () => {
    const option = f.doc.querySelector('[role="option"]');
    option.setAttribute("aria-selected", "true");
  });
  const result = await withFixtureClock(f.window, () =>
    chooseAnswer(f.input, label),
  );
  assert.equal(result === null, true, "the click did not close the list");
  assert.equal(f.reader.scan()[0].public.filled, false);
  f.doc.getElementById("location-options").remove();
  f.input.setAttribute("aria-expanded", "false");
  assert.equal(f.reader.scan()[0].public.filled, false);
});

test("strict selection rejects partial, ambiguous and uncommitted answers", async () => {
  const kind = "rippling";
  for (const config of [
    { options: ["California North"], answer: "California" },
    { options: ["California", "California"], answer: "California" },
    { options: ["California"], answer: "California", committed: false },
  ]) {
    const f = fixture(kind, config);
    try {
      assert.equal(
        await chooseAnswer(f.canonical, config.answer, { timeout: 25 }),
        null,
        kind,
      );
      assert.equal(f.reader.scan()[0].public.filled, false, kind);
    } finally {
      f.close();
    }
  }
});

test("later candidate arrival cannot write after cancellation, replacement or human edits", async () => {
  for (const change of ["cancel", "replace", "edit"]) {
    const f = fixture("ashby", { delay: 25 });
    let allowed = true;
    try {
      const pending = chooseAnswer(f.canonical, "California", {
        timeout: 60,
        canProceed: () => allowed,
      });
      await new Promise((resolve) => f.window.setTimeout(resolve, 5));
      if (change === "cancel") allowed = false;
      if (change === "replace") f.input.replaceWith(f.input.cloneNode());
      if (change === "edit") {
        f.input.value = "User edit";
        f.input.dispatchEvent(new f.window.Event("input", { bubbles: true }));
      }
      assert.equal(await pending, null);
      assert.equal(
        f.events.some((event) => /^option:.*:click$/.test(event)),
        false,
      );
    } finally {
      f.close();
    }
  }
});

test("an Ashby option probe releases sibling fields before scanning and can reopen the same query", async (t) => {
  const label = "Example West Campus",
    searches = [];
  const f = fixture("ashby", { options: [label, "Another"] });
  t.after(() => f.close());
  const sibling = f.doc.createElement("textarea");
  sibling.setAttribute("aria-label", "Describe a project");
  f.input.closest("form").append(sibling);
  f.input.addEventListener("input", () => {
    searches.push(f.input.value);
    const list = f.doc.getElementById("location-options");
    if (searches.length > 1) list.prepend(list.lastElementChild);
    for (const option of list.children)
      option.hidden = f.input.value !== "West";
    f.input.setAttribute("aria-expanded", "true");
    sibling.setAttribute("aria-hidden", "true");
  });
  f.input.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    f.window.setTimeout(() => {
      f.doc.getElementById("location-options").hidden = true;
      f.input.setAttribute("aria-expanded", "false");
      f.input.value = "";
      sibling.removeAttribute("aria-hidden");
    }, 0);
  });
  const row = f.reader.scan().find((item) => item.node === f.input);
  const options = await f.reader.readOptions(row, () => true, {
    answer: "West",
  });
  assert.equal(options[0]?.label, label);
  assert.ok(f.reader.scan().some((item) => item.node === sibling));
  await f.reader.apply(row, label);
  assert.deepEqual(searches, ["West", "West"]);
  assert.equal(f.controls.value(f.input), label);
});
