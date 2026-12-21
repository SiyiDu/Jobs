import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { JobsFormPipeline } from "../src/custom/form-pipeline.js";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

test("SmartRecruiters saves the current entry only with the retained Profile months", async (t) => {
  for (const outcome of ["accepted", "flatpickr", "cleared", "replaced"]) {
    const h = await adapterPage(t, {
      site: "smartrecruiters",
      url: "https://jobs.smartrecruiters.com/oneclick-ui/company/Example/publication/1234567",
      html: `<oc-oneclick-form><oc-personal-information><label>First name<input id="first-name-input" required></label></oc-personal-information>
        <div data-test="experience"><button data-test="add-experience">Add</button></div>
        <button data-test="footer-next">Next</button></oc-oneclick-form>`,
    });
    const root = h.doc.querySelector("oc-oneclick-form");
    const actions = [];
    root.querySelector("[data-test=footer-next]").onclick = () =>
      actions.push("next");
    root.querySelector("[data-test=add-experience]").onclick = () => {
      actions.push("add");
      const editor = h.doc.createElement("oc-experience-entry");
      editor.innerHTML = `<div data-test="experience-edit-form">
        <div data-test="experience-date-from"><spl-date-field type="month-year" label="From"></spl-date-field></div>
        <div data-test="experience-date-to"><spl-date-field type="month-year" label="To"></spl-date-field></div>
        <button data-test="experience-save">Save</button></div>`;
      root.append(editor);
      const [from, to] = [...editor.querySelectorAll("spl-date-field")].map(
        (host) => {
          const shadow = host.attachShadow({ mode: "open" });
          shadow.innerHTML =
            "<spl-internal-form-field><spl-date-picker></spl-date-picker></spl-internal-form-field>";
          const inner = shadow
            .querySelector("spl-date-picker")
            .attachShadow({ mode: "open" });
          inner.innerHTML = "<input>";
          if (outcome === "flatpickr") {
            const input = inner.querySelector("input");
            input.className = "c-spl-date-picker-input flatpickr-input";
            input.onblur = () => {
              if (input.value.includes("/")) input.value = "2025-01-01";
            };
          }
          return inner.querySelector("input");
        },
      );
      to.onkeyup = (event) => {
        if (event.key !== "Enter") return;
        if (outcome === "cleared") from.value = "";
        if (outcome === "replaced") editor.replaceWith(editor.cloneNode(true));
      };
      editor.querySelector("button").onclick = () => {
        actions.push([from.value, to.value]);
        editor.remove();
      };
    };
    const current = {
      ...profile,
      educationData: [],
      jobData: [{ startDate: "2025-06", endDate: "2025-09" }],
    };
    await h.fill(
      (w, live) => w.smartrecruitersFillApplication(current, live, root),
      {
        current,
        root,
        action: "next",
        selector: "[data-test=footer-next]",
      },
    );
    assert.deepEqual(
      actions,
      outcome === "accepted"
        ? ["add", ["06/2025", "09/2025"], "next"]
        : outcome === "flatpickr"
          ? ["add", ["2025-06-01", "2025-09-01"], "next"]
          : ["add"],
      outcome,
    );
    if (outcome === "cleared" || outcome === "replaced")
      assert.ok(h.phases.includes("complete-manually"));
  }
});

test("SmartRecruiters keeps a replaced field in its entry but never follows another entry", async () => {
  const w = new JSDOM(
    "<form><oc-education-entry><label>Degree<input></label></oc-education-entry></form>",
    {
      url: "https://jobs.smartrecruiters.com/fixture",
    },
  ).window;
  try {
    const root = w.document.querySelector("form");
    const entry = root.firstElementChild;
    const first = entry.querySelector("input");
    const book = JobsFormPipeline.ledger(root);
    assert.equal(
      (
        await JobsFormPipeline.write(
          first,
          { value: "First degree" },
          { ledger: book, root, decider: "binding:degree" },
        )
      ).ok,
      true,
    );
    const replacement = first.cloneNode();
    replacement.value = first.value;
    first.replaceWith(replacement);
    assert.equal(book.peek(replacement)?.state, "decided");
    entry.remove();
    const second = w.document.createElement("oc-education-entry");
    second.innerHTML = "<label>Degree<input></label>";
    root.append(second);
    const next = second.querySelector("input");
    assert.equal(book.peek(next), null);
    assert.equal(
      (
        await JobsFormPipeline.write(
          next,
          { value: "Second degree" },
          { ledger: book, root, decider: "binding:degree" },
        )
      ).ok,
      true,
    );
    assert.equal(next.value, "Second degree");
  } finally {
    w.close();
  }
});
