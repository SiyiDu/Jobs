import test from "node:test";
import assert from "node:assert/strict";
import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { leverLocationFixture } from "./helpers/lever-location-fixture.mjs";

const answer = "Example City, Example Region";

test("Lever's unmarked location is optional even if its selection readback is uncertain", async () => {
  const f = leverLocationFixture();
  try {
    f.input.removeAttribute("required");
    f.heading.textContent = "Current location";
    assert(await chooseAnswer(f.input, answer, { timeout: 100 }));
    // A late resume parser can reset the hidden object without changing text.
    f.backing.value = '{"name":""}';
    const field = f.reader.scan()[0].public;
    assert.equal(field.required, false);
    assert.equal(field.requiredKnown, true);
    assert.equal(
      field.filled,
      false,
      "Do not certify an empty saved selection",
    );
    assert.equal(f.reader.state().ready, true);
    assert.equal(f.reader.state().blockers.length, 0);
    f.input.dispatchEvent(new f.window.Event("input", { bubbles: true }));
    assert.equal(f.reader.scan()[0].public.completion, "unconfirmed");
    assert.equal(f.reader.state().ready, true);
    f.input.setAttribute("aria-invalid", "true");
    assert.equal(
      f.reader.state().ready,
      false,
      "Actual site rejection still blocks",
    );
  } finally {
    f.close();
  }
});

for (const marker of ["✱", "＊", '<span class="required">Required</span>'])
  test(`Lever required title ${marker} still blocks an uncommitted location`, () => {
    const f = leverLocationFixture();
    try {
      f.input.removeAttribute("required");
      f.heading.innerHTML = "Current location " + marker;
      f.input.value = answer;
      const field = f.reader.scan()[0].public;
      assert.equal(field.required, true);
      assert.equal(field.requiredKnown, true);
      assert.equal(f.reader.state().ready, false);
    } finally {
      f.close();
    }
  });

test("Lever's empty-name JSON is not a committed location", () => {
  const f = leverLocationFixture();
  try {
    f.input.value = answer;
    for (const value of ['{"name":""}', "{}", "null", "undefined", ""]) {
      f.backing.value = value;
      assert.equal(f.reader.scan()[0].public.filled, false, value);
      assert.equal(f.reader.state().ready, false, value);
    }
    f.backing.value = JSON.stringify({ name: answer, id: "selected" });
    assert.equal(f.reader.scan()[0].public.filled, true);
    f.input.value = "Another city";
    assert.equal(f.reader.scan()[0].public.filled, false);
    assert.equal(f.requests.length, 0);
    assert.equal(f.selections.length, 0);
  } finally {
    f.close();
  }
});

test("Lever search keeps its label stable and commits on native mousedown", async () => {
  const f = leverLocationFixture();
  try {
    assert.equal(f.reader.scan()[0].public.question, "Current location *");
    assert(await chooseAnswer(f.input, answer, { timeout: 100 }));
    assert.equal(f.reader.scan()[0].public.question, "Current location *");
    assert.equal(f.reader.state().ready, true);
    assert.equal(JSON.parse(f.backing.value).name, answer);
    f.input.blur();
    assert.equal(f.input.value, answer);
    assert.equal(f.reader.scan()[0].public.filled, true);
    assert.equal(f.requests.length, 1);
    assert.equal(f.selections.length, 1);
  } finally {
    f.close();
  }
});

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

test("Lever review selects and retains an observed option without searching again", async () => {
  const f = leverLocationFixture();
  try {
    const options = await f.reader.readOptions(f.reader.scan()[0], () => true, {
      answer,
      timeout: 100,
    });
    assert.equal(options.length, 1);
    assert.equal(f.reader.scan()[0].public.filled, false);
    await f.reader.apply(f.reader.scan()[0], answer);
    f.input.blur();
    assert.equal(f.reader.response(f.reader.scan()[0]).response, answer);
    assert.equal(f.requests.length, 1);
    assert.equal(f.selections.length, 1);
    assert.equal(JSON.parse(f.backing.value).id, "fresh");
  } finally {
    f.close();
  }
});

test("Lever's retained form error does not mean the selected location is missing", async () => {
  const f = leverLocationFixture();
  try {
    const error = f.doc.createElement("p");
    error.className = "error-message";
    error.textContent =
      "There was an error verifying your application. Please try again.";
    f.doc.querySelector("form").prepend(error);
    assert.equal(f.reader.state().phase, "complete-required");
    assert(await chooseAnswer(f.input, answer, { timeout: 100 }));
    const state = f.reader.state();
    assert.equal(state.invalid.length, 0);
    assert.equal(state.blockers.length, 0);
    assert.equal(state.phase, "form-error");
    assert.equal(
      state.ready,
      false,
      "A visible website error still blocks automatic submission",
    );
    assert.equal(f.reader.response(state.rows[0]).response, answer);
    error.hidden = true;
    assert.equal(f.reader.state().ready, true);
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

for (const changed of ["question", "user-input", "cancel"])
  test(`Lever cancels pending selection after ${changed}`, async () => {
    let active = true;
    const f = leverLocationFixture({
      onSearch() {
        if (changed === "question")
          f.heading.textContent = "Different question";
        if (changed === "cancel") active = false;
        if (changed === "user-input") {
          f.input.value = "Person's new query";
          f.input.dispatchEvent(new f.window.Event("input", { bubbles: true }));
        }
      },
    });
    try {
      assert.equal(
        await chooseAnswer(f.input, answer, {
          timeout: 100,
          canProceed: () => active,
        }),
        null,
      );
      assert.equal(f.selections.length, 0);
      assert.equal(JSON.parse(f.backing.value).name, "");
      if (changed === "user-input")
        assert.equal(f.input.value, "Person's new query");
    } finally {
      f.close();
    }
  });
