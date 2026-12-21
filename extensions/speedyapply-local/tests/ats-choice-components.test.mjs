import { withFixtureClock } from "./helpers/fixture-clock.mjs";
import { chooseAnswer } from "./helpers/choose-answer.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers/ats-choice-fixtures.mjs";

test("Paylocity never falls back to the first option", async () => {
  const h = await fixture("paylocity-search");
  try {
    assert.equal(
      await chooseAnswer(h.control, "Unlisted", { timeout: 25 }),
      null,
    );
    assert.equal(h.api.value(h.control), "");
    assert(!h.doc.querySelector('[aria-selected="true"]'));
  } finally {
    h.close();
  }
});

test("an uncommitted click is not a committed answer", async () => {
  for (const kind of [
    "paylocity-dropdown",
    "eightfold-question",
    "eightfold-combobox",
    "tiktok-dropdown",
  ]) {
    const h = await fixture(kind, { uncommitted: true });
    try {
      assert.equal(
        await withFixtureClock(h.w, () =>
          chooseAnswer(h.control, "Daytime", { timeout: 25 }),
        ),
        null,
      );
      assert.equal(h.api.value(h.control), "");
    } finally {
      h.close();
    }
  }
});

test("a changed Eightfold input cancels a pending option load before selecting", async () => {
  const h = await fixture("eightfold-combobox");
  try {
    const list = h.doc.querySelector("ul");
    list.replaceChildren();
    const pending = chooseAnswer(h.control, "Daytime", { timeout: 30 });
    h.control.value = "Manual edit";
    h.control.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    const option = h.doc.createElement("li");
    option.innerHTML = '<button type="button" role="option">Daytime</button>';
    list.append(option);
    let clicked = false;
    option.querySelector("button").onclick = () => (clicked = true);
    assert.equal(await pending, null);
    assert.equal(clicked, false);
    assert.equal(h.control.value, "Manual edit");
  } finally {
    h.close();
  }
});

test("partial virtual TikTok options remain unknown instead of choosing the first rendered item", async () => {
  const h = await fixture("tiktok-disclosure", { virtualComplete: false });
  try {
    assert.deepEqual(Array.from(await h.api.readOptions(h.control)), []);
    assert.equal(
      await chooseAnswer(h.control, "Daytime", { timeout: 25 }),
      null,
    );
    assert.equal(h.api.value(h.control), "");
  } finally {
    h.close();
  }
});
