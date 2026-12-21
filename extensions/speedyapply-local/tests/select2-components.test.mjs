import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";
const pageSource = await formSource();

function fixture({
  required = true,
  initial = "",
  commit = true,
  lever = true,
  title = "Which institution do you attend?",
} = {}) {
  const dom = new JSDOM(
    `<form><div class="application-question">
    <div class="application-label"><div class="text">${title}${required ? '<span class="required">✱</span>' : ""}</div></div>
    <div class="application-field ${required ? "required-field" : ""}">
      ${lever ? "" : `<label for="school">${title}</label>`}
      <select id="school" class="select2-hidden-accessible" aria-hidden="true" tabindex="-1" ${required ? "required" : ""}>
        <option value="">Select an institution</option><option value="a">Example Institute</option><option value="b">Sample College</option>
      </select><span class="select2-container"><span class="selection">
        <span class="select2-selection select2-selection--single" role="combobox" tabindex="0" aria-expanded="false" aria-labelledby="select2-school-container">
          <span id="select2-school-container" class="select2-selection__rendered"><span class="select2-selection__placeholder">Select an institution</span></span>
        </span></span><span class="dropdown-wrapper" aria-hidden="true"></span></span>
    </div></div></form>`,
    {
      url: lever
        ? "https://jobs.lever.co/fixture/role/apply"
        : "https://careers.example.test/apply",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    doc = w.document;
  w.eval(pageSource);
  const wait = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (read, options) =>
    wait(read, { ...options, timeout: 80 });
  const native = doc.querySelector("select"),
    box = doc.querySelector('[role="combobox"]');
  const rendered = doc.getElementById("select2-school-container"),
    events = [];
  const closeMenu = () => {
    doc.getElementById("school-results")?.remove();
    box.setAttribute("aria-expanded", "false");
    box.removeAttribute("aria-owns");
  };
  const show = () => {
    if (box.getAttribute("aria-expanded") === "true") return;
    const menu = doc.createElement("ul");
    menu.id = "school-results";
    menu.setAttribute("role", "tree");
    for (const option of [...native.options].slice(1)) {
      const item = doc.createElement("li");
      item.className = "select2-results__option";
      item.setAttribute("role", "treeitem");
      item.setAttribute("aria-selected", "false");
      item.textContent = option.label;
      item.addEventListener("mouseup", () => {
        events.push(option.value);
        rendered.textContent = option.label;
        if (commit) native.value = option.value;
        closeMenu();
      });
      menu.append(item);
    }
    doc.body.append(menu);
    box.setAttribute("aria-expanded", "true");
    box.setAttribute("aria-owns", menu.id);
  };
  box.addEventListener("keydown", (event) => {
    if (event.which === 13) show();
    if (event.which === 27) closeMenu();
  });
  native.value = initial;
  if (initial) rendered.textContent = native.selectedOptions[0].label;
  const reader = w.JobsControlFields.create(
    doc,
    () => doc.querySelector("form"),
    { write: true },
  );
  return {
    w,
    doc,
    native,
    box,
    rendered,
    reader,
    events,
    title,
    row: () => reader.scan()[0],
    close: () => w.close(),
  };
}

test("Select2 does not certify a display-only change when the native selection stays empty", async () => {
  const h = fixture({ commit: false });
  try {
    await assert.rejects(
      h.reader.apply(h.row(), "Sample College"),
      /not committed/,
    );
    assert.equal(h.row().public.filled, false);
    assert.equal(h.reader.state().ready, false);
    assert.equal(h.native.value, "");
  } finally {
    h.close();
  }
});
