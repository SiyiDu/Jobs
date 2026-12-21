import { formSource } from "./helpers/fixture.mjs";
import { withFixtureClock } from "./helpers/fixture-clock.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const source = await formSource(
  ["source/content/adapters/workday.js", "workday-controls"],
  {
    doubles: {
      "source/content/shared/dom-controls.js": [
        "jobsFindXPath",
        "jobsClick",
        "jobsWaitForXPathNodes",
      ],
    },
  },
);

function page(html) {
  const w = new JSDOM(
      '<form data-automation-id="applyFlowPage">' + html + "</form>",
      {
        url: "https://fixture.myworkdayjobs.com/apply",
        runScripts: "outside-only",
      },
    ).window,
    doc = w.document;
  w.eval(source);
  const all = (query) => {
    const result = doc.evaluate(
      query,
      doc,
      null,
      w.XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
      null,
    );
    return Array.from({ length: result.snapshotLength }, (_, i) =>
      result.snapshotItem(i),
    );
  };
  Object.assign(w, {
    jobsFindXPath: (query) => all(query)[0] || null,
    jobsWaitForXPathNodes: async (query) => all(query),
    jobsLowercaseXPath: (value) =>
      `translate(${value}, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')`,
  });
  return { w, doc };
}
// A Workday listbox: a button whose options mount when it is opened.
function listbox(doc, button, labels, onChoose = () => {}) {
  button.onclick = () => {
    const id = button.id + "-list";
    doc.getElementById(id)?.remove();
    button.setAttribute("aria-controls", id);
    doc.body.insertAdjacentHTML(
      "beforeend",
      `<ul id="${id}" role="listbox">` +
        labels.map((label) => `<li role="option">${label}</li>`).join("") +
        "</ul>",
    );
    for (const option of doc.getElementById(id).children)
      option.onclick = () => {
        button.textContent = option.textContent;
        doc.getElementById(id).remove();
        onChoose(option.textContent);
      };
  };
}

test("Workday adds each language once and groups its fluency and ratings by the selected language", async () => {
  const { w, doc } = page(
    '<div aria-labelledby="Languages-section"><button type="button" data-automation-id="add-button">Add</button></div>',
  );
  const add = doc.querySelector("button");
  let clicks = 0;
  add.onclick = () => {
    const n = ++clicks;
    const prefix = "language-" + (100 + n);
    const panel = (n === 1 ? "Language" : "Languages") + "-" + n + "-panel";
    add.insertAdjacentHTML(
      "beforebegin",
      `<div aria-labelledby="${panel}"><h5 id="${panel}">Language ${n}</h5>
        <div data-automation-id="formField-language"><label for="${prefix}--language">Language*</label><button type="button" name="language" id="${prefix}--language" aria-haspopup="listbox">Select One</button></div>
        <label>Fluent<input type="checkbox" name="native" id="${prefix}--native"></label></div>`,
    );
    const row = add.previousElementSibling;
    listbox(doc, row.querySelector("button"), ["English", "French"]);
    const skills =
      n === 1
        ? ["Listening", "Speaking", "Reading", "Writing", "Overall"]
        : ["All Skills", "Comprehension", "Reading and Writing", "Speaking"];
    skills.forEach((skill, i) => {
      const id = prefix + "--key" + i;
      row.insertAdjacentHTML(
        "beforeend",
        `<div data-automation-id="formField-key${i}"><label for="${id}">${skill}*</label><button type="button" name="key${i}" id="${id}" aria-haspopup="listbox">Select One</button></div>`,
      );
      listbox(
        doc,
        doc.getElementById(id),
        n === 1
          ? ["1 - Beginner", "4 - Advanced", "5 - Fluent"]
          : ["1 - Beginner", "4 - Fluent", "5 - Business Fluent"],
      );
    });
  };
  w.jobsClick = (path) => w.jobsFindXPath(path).click();

  try {
    await withFixtureClock(w, () =>
      w.workdayFillLanguages([
        {
          language: "English",
          fluent: true,
          proficiency: "Full Professional Proficiency",
        },
        { language: "French", fluent: false, proficiency: "Beginner" },
      ]),
    );
    assert.equal(clicks, 2);
    const rows = w.JobsControlFields.create(doc).scan();
    for (const [prefix, language, count, rating] of [
      ["language-101", "Language 1 — English", 5, "5 - Fluent"],
      ["language-102", "Language 2 — French", 4, "1 - Beginner"],
    ]) {
      const children = rows.filter(
        ({ node }) => node.id.startsWith(prefix) && node.name !== "language",
      );
      assert.equal(children.length, count + 1);
      for (const child of children) {
        assert.equal(child.public.section, language);
        assert.ok(child.description.includes(language));
        if (child.node.name === "native")
          assert.equal(child.node.checked, count === 5);
        else assert.equal(child.node.textContent, rating);
      }
    }
  } finally {
    w.close();
  }
});

test("a Workday list value the page drops right after its commit is not counted as kept", async () => {
  for (const drop of [false, true]) {
    const { w, doc } = page(
      '<div data-automation-id="formField-age"><label for="age">Are you at least 18 years of age?*</label><button type="button" id="age" aria-haspopup="listbox">Select One</button></div>',
    );
    const button = doc.getElementById("age");
    w.JobsWorkdayControls.listbox(button);
    // Excellus: a neighbouring write re-rendered the list and cleared it ~0.2 s after the commit.
    listbox(doc, button, ["Yes", "No"], () => {
      if (drop)
        w.setTimeout(() => {
          button.textContent = "Select One";
        }, 60);
    });
    try {
      const root = doc.querySelector("form");
      assert(
        await w.JobsControlFields.chooseSpec(
          button,
          w.JobsProfileAnswers.literalSpec("known-answer", "Yes"),
        ),
      );
      assert.equal(await w.JobsFormPipeline.held(root, button), !drop);
    } finally {
      w.close();
    }
  }
});
