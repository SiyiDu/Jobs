import test from "node:test";
import assert from "node:assert/strict";
import { captureCorpus } from "../src/custom/corpus-case.js";
import { recordCorpusOptions } from "../src/custom/corpus-observations.js";
import {
  readerWindow,
  seedCorpus,
  syntheticProfiles,
  hash,
  corpusQuestionKey,
  corpusReport,
} from "../scripts/corpus-runner.mjs";

function syntheticCache(pages) {
  const aiRevision = { promptHash: "fixture-prompt", model: "fixture-model" };
  const aiAnswers = [];
  for (const { id, page } of pages)
    for (const field of page.fields) {
      const values = {
        "Are you legally authorized to work in the United States?": [
          "Yes",
          "Yes",
          "Yes",
          null,
        ],
        "Will you require sponsorship in the future?": [
          "No",
          "Yes",
          "No",
          null,
        ],
        "Will you be able to work without future sponsorship?": [
          "Yes",
          "No",
          "Yes",
          null,
        ],
      }[field.question];
      if (!values) continue;
      syntheticProfiles.forEach((profile, i) =>
        aiAnswers.push({
          pageId: id,
          questionId: corpusQuestionKey(field),
          identity: profile.id,
          profileHash: hash(profile),
          ...aiRevision,
          answer: {
            kind: values[i] === null ? "unknown" : "answer",
            value: values[i],
          },
        }),
      );
    }
  return { aiRevision, aiAnswers };
}
test("corpus keeps prompts but removes values, selections, credentials and file names without page writes", () => {
  const dom = readerWindow(
    '<form><p>Welcome Sample Person</p><div class="field"><label for="email">Email</label><input id="email" type="email" value="private@example.test"></div><div class="field"><label for="s">Work authorization</label><select id="s"><option value="yes" selected>Yes</option><option value="no">No</option></select></div><input type="password" value="secret"><textarea>Private narrative</textarea><span data-automation-id="fileName">resume.pdf</span></form>',
  );
  try {
    const w = dom.window,
      root = w.document.querySelector("form"),
      reader = w.JobsControlFields.create(w.document);
    assert.equal(reader.apply, undefined);
    assert.equal(reader.readOptions, undefined);
    let writes = 0;
    root.addEventListener("input", () => writes++);
    const page = captureCorpus({
      root,
      rows: reader.scan(),
      profile: { nameData: { fullName: "Sample Person" } },
    });
    const serialized = JSON.stringify(page);
    for (const secret of [
      "Sample Person",
      "private@example.test",
      "Private narrative",
      "resume.pdf",
      '"selected"',
      '"checked"',
      '"password"',
    ])
      assert(!serialized.includes(secret), secret);
    assert(serialized.includes("Work authorization"));
    assert(serialized.includes('"Yes"'));
    assert.equal(writes, 0);
    assert.equal(
      w.document.querySelector("input").value,
      "private@example.test",
    );
    assert.equal(
      captureCorpus({ root, rows: reader.scan(), review: true }),
      null,
    );
  } finally {
    dom.window.close();
  }
});

test("corpus refuses answers for another identity revision or page and never treats cache as gold", () => {
  const pages = seedCorpus(),
    corpus = { pages, ...syntheticCache(pages) };
  corpus.aiAnswers[0].profileHash = "outdated";
  const report = corpusReport(corpus);
  assert(report.summary.missingAI > 0);
  assert.equal(report.summary.answerAccuracy, null);
  const good = corpus.aiAnswers.find((row) => row.identity === "opt");
  corpus.goldAnswers = [
    { ...good, value: "Wrong fixture gold", confirmed: true, origin: "person" },
  ];
  assert.equal(corpusReport(corpus).summary.answerAccuracy, 0);
});

function workdayDropdown(selected = "Female") {
  return readerWindow(
    `<form><div data-automation-id="formField-gender"><label for="gender">Gender</label><button id="gender" aria-haspopup="listbox" aria-label="Gender Required ${selected}" title="${selected}"><span>${selected}</span></button></div></form>`,
    "https://example.myworkdayjobs.com/apply",
  );
}

test("Workday selected text and accessible attributes are absent from inert snapshots", () => {
  const dom = workdayDropdown();
  try {
    const w = dom.window,
      rows = w.JobsControlFields.create(w.document).scan();
    assert.equal(rows[0].public.type, "combobox");
    recordCorpusOptions(rows[0].node, ["Female", "Male"]);
    const page = captureCorpus({
      root: w.document.querySelector("form"),
      rows,
      platform: "workday",
    });
    assert(!JSON.stringify(page.trees).includes("Female"));
    assert.equal(page.fields[0].question, "Gender");
    assert.deepEqual(
      page.fields[0].options.map((o) => o.label),
      ["Female", "Male"],
    );
    assert.equal(rows[0].node.textContent, "Female");
  } finally {
    dom.window.close();
  }
});
