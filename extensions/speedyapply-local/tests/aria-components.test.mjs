import { JobsControlFields } from "../src/custom/control-fields.js";
import { observeControls } from "../src/custom/control-observations.js";
import test from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

// A standard ARIA 1.2 select-only combobox or an editable search combobox,
// driven by page script exactly like an unknown site's own widget.
function setup(
  body,
  {
    url = "https://careers.example.test/apply",
    commit = true,
    search = false,
  } = {},
) {
  const dom = new JSDOM("<!doctype html><form>" + body + "</form>", {
      url,
    }),
    w = dom.window,
    doc = w.document;
  const notes = [],
    traces = [];
  observeControls({
    note: (type, node, detail) => notes.push({ type, detail }),
    trace: (node, entry) => traces.push(entry),
  });
  const box = doc.querySelector('[role="combobox"]'),
    list = doc.getElementById(box.getAttribute("aria-controls"));
  const input = box.matches("input") ? box : null;
  const open = () => {
    list.hidden = false;
    box.setAttribute("aria-expanded", "true");
  };
  const close = () => {
    list.hidden = true;
    box.setAttribute("aria-expanded", "false");
  };
  box.addEventListener("click", () => (list.hidden ? open() : close()));
  box.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") open();
    if (event.key === "Escape") close();
  });
  if (search)
    input.addEventListener("input", () => {
      const query = input.value.toLowerCase();
      list.innerHTML = query
        ? ["Physics", "Physical Therapy", "Philosophy"]
            .filter((item) => item.toLowerCase().startsWith(query.slice(0, 4)))
            .map((item) => `<li role="option">${item}</li>`)
            .join("")
        : "";
    });
  list.addEventListener("click", (event) => {
    const option = event.target.closest('[role="option"]');
    if (!option || !commit) return;
    if (input) input.value = option.textContent;
    else box.textContent = option.textContent;
    close();
  });
  const reader = JobsControlFields.create(
    doc,
    () => doc.querySelector("form"),
    { write: true },
  );
  return {
    w,
    doc,
    box,
    list,
    notes,
    traces,
    reader,
    row: () => reader.scan().find((row) => row.node === box),
    close() {
      observeControls(undefined);
      w.close();
    },
  };
}
const select = (
  extra = "",
) => `<label id="pronouns-label">Preferred pronouns</label>
  <div role="combobox" tabindex="0" aria-labelledby="pronouns-label" aria-controls="pronouns-list" aria-expanded="false" ${extra}>Select...</div>
  <ul role="listbox" id="pronouns-list" hidden><li role="option">She/her</li><li role="option">He/him</li><li role="option">They/them</li></ul>`;

test("Workable reads a leading star only from this question's heading", (t) => {
  for (const [html, required] of [
    [select().replace("Preferred", "* Preferred"), true],
    ["<span>*</span>" + select(), true],
    ["<span>* Other question</span>" + select(), false],
    [select().replace(/<label.*?<\/label>/, "<div>* Preferred pronouns</div>")
      .replace('aria-labelledby="pronouns-label"', 'aria-label="Preferred pronouns"'), true],
    [select(), false],
  ]) {
    const h = setup(
      html,
      { url: "https://apply.workable.com/example/j/123/apply" },
    );
    t.after(() => h.close());
    assert.equal(h.row().public.required, required);
    if (required) assert.equal(h.row().public.completion, "required-empty");
  }
});

test("unknown requiredness only blocks a readable combobox while blank", async (t) => {
  const h = setup(select(), {
    url: "https://apply.workable.com/example/j/123/apply",
  });
  t.after(() => h.close());
  assert.equal(h.row().public.completion, "unknown-requiredness");
  await h.reader.apply(h.row(), "They/them");
  const field = h.row().public;
  assert.equal(field.requiredKnown, false);
  assert.equal(field.completion, "filled");
  assert.equal(JobsControlFields.blocksCompletion(field), false);
  assert.equal(h.reader.state().phase, "page-complete");
  h.box.setAttribute("aria-invalid", "true");
  assert.equal(JobsControlFields.blocksCompletion(h.row().public), true);
});

test("option matching and commit validation stay within the reader's own form", async () => {
  const h = setup(select());
  try {
    const other = h.doc.createElement("form");
    other.innerHTML = "<label>Preferred pronouns<input></label>";
    h.doc.body.append(other);
    let reads = 0;
    Object.defineProperty(other.querySelector("input"), "value", {
      get() {
        reads++;
        return "Other draft";
      },
    });
    await h.reader.apply(h.row(), "They/them");
    assert.equal(h.row().raw, "They/them");
    assert.equal(reads, 0);
  } finally {
    h.close();
  }
});

test("option discovery waits for a delayed list dismissal and leaves a pre-opened menu alone", async (t) => {
  const h = setup(select());
  t.after(() => h.close());
  h.box.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      h.box.setAttribute("aria-expanded", "false");
      h.w.setTimeout(() => {
        h.list.hidden = true;
      }, 20);
    },
    true,
  );
  assert.equal((await h.reader.readOptions(h.row())).length, 3);
  assert.equal(h.list.hidden, true);
  h.box.click();
  await h.reader.readOptions(h.row());
  assert.equal(h.box.getAttribute("aria-expanded"), "true");
});

function workableDropdown(t) {
  const h = setup(
    `<span id="schedule-label">Preferred schedule</span>
     <div data-input-type="select" data-ui="schedule">
       <label><input role="combobox" readonly aria-labelledby="schedule-label"
         aria-controls="schedule-list" aria-expanded="false"></label>
       <div hidden id="schedule-popup">
         <div data-role="search"><input type="search" placeholder="Search"></div>
         <div role="listbox" id="schedule-list">
           <div role="option" value="1">Full time</div>
           <div role="option" value="2"><svg><desc>SVG fallback</desc></svg>Part time</div>
         </div>
       </div>
       <input name="schedule" required aria-hidden="true" tabindex="-1">
     </div>
     <label>Search preferences <input type="search"></label>`,
    { url: "https://apply.workable.com/example/j/123/apply", commit: false },
  );
  t.after(() => h.close());
  h.doc.querySelector("form").dataset.ui = "application-form";
  const widget = h.box.closest('[data-ui="schedule"]');
  const backing = widget.querySelector('input[name="schedule"]');
  const popup = h.doc.getElementById("schedule-popup");
  h.box.addEventListener("click", () => (popup.hidden = h.list.hidden));
  h.box.addEventListener("keydown", (event) => {
    if (event.key === "Escape") popup.hidden = true;
  });
  h.list.hidden = true;
  return { ...h, widget, backing, popup };
}

test("Workable tracks the question and its validation while the option filter is open", (t) => {
  const h = workableDropdown(t);
  h.box.click();
  assert.deepEqual(
    h.reader.scan().map((row) => row.public.question),
    ["Preferred schedule", "Search preferences"],
  );
  h.box.click();
  h.box.value = "Part time";
  assert.equal(h.row().public.completion, "required-empty");
  h.backing.value = "2";
  assert.equal(h.row().public.completion, "filled");
  h.widget.dataset.error = "true";
  const state = h.reader.state();
  assert.equal(state.phase, "complete-required");
  assert.equal(h.row().public.completion, "invalid");
  delete h.widget.dataset.error;
  assert.equal(h.row().public.completion, "filled");
});

test("Workable commits the named option only after the matching option ID is stored", async (t) => {
  const h = workableDropdown(t);
  let commit = false;
  h.list.addEventListener("click", (event) => {
    const option = event.target.closest('[role="option"]');
    h.box.value = "Part time";
    h.backing.value = commit ? option.getAttribute("value") : "1";
    h.box.setAttribute("aria-expanded", "false");
    h.list.hidden = h.popup.hidden = true;
  });
  const options = await h.reader.readOptions(h.row());
  assert.deepEqual(
    options.map((item) => item.label),
    ["Full time", "Part time"],
  );
  await assert.rejects(h.reader.apply(h.row(), "Part time"), /not committed/);
  assert.equal(h.row().public.completion, "unconfirmed");
  commit = true;
  await h.reader.apply(h.row(), "Part time", undefined, { replace: true });
  assert.equal(h.backing.value, "2");
  assert.equal(h.row().public.completion, "filled");
});
