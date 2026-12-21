import { chooseAnswer } from "./helpers/choose-answer.mjs";
import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const pageSource = await formSource([
  "disclosure-controls",
  "source/content/adapters/comeet.js",
]);

function fixture({ evidence = "aria", commit = true, duplicate = false } = {}) {
  const groups = {
    Gender: ["Male", "Female", "Prefer not to say"],
    Ethnicity: ["Asian", "White", "Prefer not to say"],
    Veteran: [
      "I identify as a veteran",
      "I am not a veteran",
      "Prefer not to say",
    ],
    Disability: [
      "Yes, I have a disability",
      "No, I do not have a disability",
      "Prefer not to say",
    ],
  };
  if (duplicate) groups.Gender.push("Female");
  const html = Object.entries(groups)
    .map(
      ([name, labels]) =>
        `<section><div><legend>${name}</legend></div><div><ul id="${name}">${labels
          .map(
            (label, index) =>
              `<li><div ${evidence === "aria" ? 'role="radio" aria-checked="false"' : ""}>${label}${evidence === "native" ? `<input type="radio" name="${name}" value="${index}">` : ""}</div></li>`,
          )
          .join("")}</ul></div></section>`,
    )
    .join("");
  const dom = new JSDOM('<form id="applyForm">' + html + "</form>", {
    url: "https://www.comeet.co/jobs/fixture/apply",
    runScripts: "outside-only",
  });
  const w = dom.window,
    doc = w.document,
    trace = [],
    diagnostics = [];
  w.eval(pageSource);
  const until = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (read, opts) => until(read, { ...opts, timeout: 70 });
  w.JobsDiagnostics = {
    note: (type, node, detail) => diagnostics.push({ type, detail }),
  };
  for (const option of doc.querySelectorAll("ul > li > div"))
    option.addEventListener("click", (event) => {
      if (event.target.matches("input")) return;
      trace.push(option.closest("ul").id + ":" + option.firstChild.textContent);
      if (!commit) return;
      if (evidence === "aria") {
        option
          .closest("ul")
          .querySelectorAll("[aria-checked]")
          .forEach((node) => node.setAttribute("aria-checked", "false"));
        option.setAttribute("aria-checked", "true");
      } else if (evidence === "native") option.querySelector("input").click();
    });
  const find = (xpath) =>
    doc.evaluate(xpath, doc, null, w.XPathResult.FIRST_ORDERED_NODE_TYPE, null)
      .singleNodeValue;
  const findAll = (xpath) => {
    const found = doc.evaluate(
      xpath,
      doc,
      null,
      w.XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
      null,
    );
    return Array.from({ length: found.snapshotLength }, (_, index) =>
      found.snapshotItem(index),
    );
  };
  const click = (xpath) => {
    const node = find(xpath);
    node?.click();
    return node;
  };
  Object.assign(w, {
    jobsFindXPath: find,
    jobsFindAllXPath: findAll,
    jobsClick: click,
  });

  return {
    w,
    doc,
    trace,
    diagnostics,
    api: w.JobsDisclosureControls,
    close: () => w.close(),
  };
}

test("without selected-state evidence a click stays unconfirmed and is not repeated", async () => {
  const strict = fixture({ evidence: "none" });
  try {
    assert.equal(
      await chooseAnswer(strict.doc.getElementById("Gender"), "Female"),
      null,
    );
    assert.equal(
      strict.api.describe(strict.doc.getElementById("Gender")).commitState,
      "unconfirmed",
    );
    assert.equal(
      await chooseAnswer(strict.doc.getElementById("Gender"), "Female"),
      null,
    );
    assert.deepEqual(
      strict.trace,
      ["Gender:Female"],
      "Unconfirmed attempts must not be repeatedly clicked",
    );
    const descriptor = strict.api.describe(strict.doc.getElementById("Gender"));
    assert.equal(descriptor.value, "");
    assert.equal(descriptor.readable, false);
  } finally {
    strict.close();
  }
});

test("duplicate, hidden and neighbouring disclosure candidates are not guessed; optional markers stay explicit", async () => {
  const h = fixture({ duplicate: true });
  try {
    const gender = h.doc.getElementById("Gender");
    assert.equal(await chooseAnswer(gender, "Female"), null);
    assert.equal(h.trace.length, 0);
    gender.lastElementChild.hidden = true;
    assert.equal(await chooseAnswer(gender, "Female"), gender);
    assert.deepEqual(h.trace, ["Gender:Female"]);
    gender.parentElement.previousElementSibling.firstElementChild.textContent =
      "Gender (optional)";
    assert.equal(h.api.describe(gender).requiredKnown, true);
    assert.equal(h.api.describe(gender).required, false);
  } finally {
    h.close();
  }
});
