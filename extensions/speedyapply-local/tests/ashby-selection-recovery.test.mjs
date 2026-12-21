import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { fixtureSource } from "./helpers/fixture.mjs";
const pageSource = await fixtureSource(["ashby-controls", "ashby-page-state"]);

function fixture(t, question = "Location") {
  const w = new JSDOM(
    `<form><div class="ashby-application-form-field-entry" data-field-path="choice">
      <label for="choice">${question} *</label><div>
        <input id="choice" role="combobox" aria-haspopup="listbox" aria-expanded="false"
          required value="Group Alpha"><button type="button">Open</button>
      </div></div></form>`,
    {
      url: "https://jobs.ashbyhq.com/fixture/application",
      runScripts: "outside-only",
    },
  ).window;
  t.after(() => w.close());
  w.eval(pageSource);

  const doc = w.document,
    entry = doc.querySelector("[data-field-path]");
  let input = doc.querySelector("input"),
    selected = "Group Alpha",
    observed;
  const gate = Promise.withResolvers();
  function attach() {
    // The rendered autocomplete and its owning field are independent of
    // extension memory. The menu is unmounted, as on the observed live page.
    input.__reactProps$fixture = { value: input.value };
    input.__reactFiber$fixture = {
      memoizedProps: input.__reactProps$fixture,
      return: {
        memoizedProps: { selectedItemText: selected },
        return: { memoizedProps: { field: { path: "choice" } } },
      },
    };
  }
  attach();
  w.chrome = {
    runtime: {
      async sendMessage(message) {
        observed = {
          message,
          data: await w.readAshbyCommit(message.path, message.phase),
        };
        await gate.promise;
        return { data: observed.data };
      },
    },
  };
  return {
    w,
    entry,
    get input() {
      return input;
    },
    edit(value, currentSelection = "") {
      input.value = value;
      selected = currentSelection;
      attach();
      input.dispatchEvent(new w.Event("input", { bubbles: true }));
    },
    rerender() {
      const replacement = input.cloneNode(true);
      input.replaceWith(replacement);
      input = replacement;
      attach();
    },
    release: gate.resolve,
    checkObservation() {
      assert.equal(observed.message.type, "jobs:ashby-commit");
      assert.equal(observed.message.phase, "selection");
      assert.equal(observed.data.state, "confirmed");
    },
  };
}

test("a delayed observation cannot restore an edited, replaced, or rebound control", async (t) => {
  for (const change of ["edit", "replace", "rebind", "cancel"]) {
    const f = fixture(t);
    let current = true;
    const refresh = f.w.JobsAshbyControls.refresh(f.input, {
      canProceed: () => current,
    });
    if (change === "edit") f.edit("Group Alpha", "");
    if (change === "replace") f.rerender();
    if (change === "rebind") f.entry.setAttribute("data-field-path", "other");
    if (change === "cancel") current = false;
    f.release();
    await refresh;
    f.checkObservation();
    assert.equal(f.w.JobsAshbyControls.selection(f.input), null, change);
  }
});
