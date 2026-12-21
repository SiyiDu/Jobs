import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { JobsControlFields } from "../src/custom/control-fields.js";

function fixture({
  modern = false,
  accept = true,
  focus = "normal",
  edge = "start",
  normalized = false,
  display = "none",
} = {}) {
  const dom = new JSDOM(
    `<form data-automation-id="${modern ? "ApplyFlowPage" : "applyFlowPage"}"><div data-automation-id="formField-${edge}Date"><label>From*</label><div id="date" data-automation-id="dateInputWrapper"><input id="month" role="spinbutton" data-automation-id="dateSectionMonth-input"><input id="year" role="spinbutton" data-automation-id="dateSectionYear-input"></div><p data-automation-id="inputAlert">The field From is required and must have a value.</p></div><label>Other (optional)<input id="outside" value="Keep"></label></form>`,
    {
      url: "https://fixture.myworkdayjobs.com/apply",
    },
  );
  const w = dom.window,
    doc = w.document;
  const node = doc.querySelector("#date"),
    parts = [doc.querySelector("#month"), doc.querySelector("#year")],
    draft = ["", ""];
  let stored = "",
    commits = 0,
    early = 0;
  if (display !== "none")
    parts.forEach((part, index) => {
      part.setAttribute("aria-valuenow", index ? "2012" : "0");
      part.insertAdjacentHTML(
        "afterend",
        `<span data-automation-id="dateSection${index ? "Year" : "Month"}-display">${index ? "2012" : "MM"}</span>`,
      );
    });
  parts.forEach((part, index) => {
    part.addEventListener("input", () => {
      const value = part.value;
      w.setTimeout(() => {
        draft[index] = normalized && value ? String(Number(value)) : value;
        part.value = draft[index];
      }, 0);
    });
    part.addEventListener("focusout", (event) => {
      if (node.contains(event.relatedTarget)) return;
      if (!draft.every(Boolean)) {
        early++;
        return;
      }
      if (accept) {
        stored = `${draft[1]}-${draft[0].padStart(2, "0")}`;
        commits++;
        doc.querySelector('[data-automation-id="inputAlert"]')?.remove();
        if (display === "accepted")
          parts.forEach((input, index) => {
            input.setAttribute("aria-valuenow", draft[index]);
            input.nextElementSibling.textContent = draft[index];
          });
      }
    });
    if (focus === "unavailable") part.focus = () => {};
  });
  if (focus === "redirected")
    parts[1].addEventListener("focus", () => parts[0].focus());
  return {
    w,
    doc,
    node,
    parts,
    stored: () => stored,
    commits: () => commits,
    early: () => early,
    reader: JobsControlFields.create(doc, () => doc.querySelector("form"), {
      write: true,
    }),
    close: () => w.close(),
  };
}
test("Workday cannot acknowledge stale visible segments even when native values changed", async () => {
  const h = fixture({ display: "stale" });
  try {
    await assert.rejects(h.reader.apply(h.reader.scan()[0], "2031-12"));
    assert.equal(h.parts[0].value, "12");
    assert.equal(h.parts[1].nextElementSibling.textContent, "2012");
  } finally {
    h.close();
  }
});
test("a focus exit during the first pending date segment stops the remaining write", async () => {
  const h = fixture();
  try {
    h.parts[0].addEventListener("input", () =>
      h.w.setTimeout(() => h.doc.querySelector("#outside").focus(), 0),
    );
    await assert.rejects(h.reader.apply(h.reader.scan()[0], "2031-12"));
    assert.equal(h.parts[1].value, "");
    assert.equal(h.stored(), "");
  } finally {
    h.close();
  }
});
