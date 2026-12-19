import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, decodePDFRawStream, PDFRawStream } from "pdf-lib";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { confirmedDraft, confirmedAnswer } from "./helpers/verified-answer.mjs";
import {
  generateDocument,
  renderDocumentAnswers,
} from "../src/custom/document-pdf.js";
import { createDraftReview } from "../src/custom/draft-review.js";
import { createDraftChecklist } from "../src/custom/draft-checklist.js";
import {
  updateDraftJournal,
  approveDraftJournal,
} from "../src/custom/draft-journal.js";

const letter =
  "Dear Hiring Team,\n\nI built a course planner and would like to work on your scheduling tools.\n\nSincerely,\nExample Applicant";
const current = {
  ...profile,
  transcriptData: {
    fileName: "grades.pdf",
    transcriptBase64: Buffer.from("%PDF-1.4 synthetic transcript").toString(
      "base64",
    ),
  },
};
async function documents(
  t,
  html,
  change = () => {},
  respond = (field) => confirmedDraft(field, letter),
  url = "https://job-boards.greenhouse.io/example/jobs/123",
) {
  const h = await adapterPage(t, {
    html:
      "<form>" +
      html +
      '<button type="button" id="submit">Submit</button></form>',
    url,
  });
  const { doc, w } = h;
  const calls = [],
    changes = [];
  let journal = updateDraftJournal(null, []);
  const send = async (action, data = {}) => {
    if (action === "put") journal = updateDraftJournal(journal, data.items);
    if (action === "approve")
      journal = approveDraftJournal(journal, data.revision);
    return journal;
  };
  w.JobsOperator.update({ mode: "person", epoch: "fixture", since: 1 });
  w.createDraftReview = (root, reader, surface, guard) =>
    createDraftReview(
      root,
      reader,
      surface,
      guard,
      createDraftChecklist(root, reader, send),
    );
  w.DataTransfer = class {
    files = [];
    items = { add: (f) => this.files.push(f) };
  };
  for (const input of doc.querySelectorAll("input[type=file]")) {
    Object.defineProperty(input, "files", { writable: true, value: [] });
    input.addEventListener("change", () => changes.push(input.id));
  }
  const transport = w.chrome.runtime.sendMessage;
  w.chrome.runtime.sendMessage = async (message) => {
    if (message.type !== "jobs:auto-answers") return transport(message);
    calls.push(message);
    change(doc);
    const answers = message.fields.map(respond);
    await renderDocumentAnswers(
      answers,
      message.documentUploads || [],
      profile,
    );
    return { data: { answers } };
  };
  let clicks = 0;
  doc.querySelector("#submit").onclick = () => clicks++;
  return {
    ...h,
    calls,
    changes,
    clicks: () => clicks,
    journal: () => journal,
    run: (bound = current) =>
      h.fill(() => {}, {
        current: bound,
        action: "submit",
        selector: "#submit",
      }),
  };
}
const file = (id, title, attrs = "") =>
  `<div role="group" aria-labelledby="${id}-label"><span id="${id}-label">${title}</span><label>Attach<input type="file" id="${id}" ${attrs}></label></div>`;
const workdayUrl =
  "https://fixture.myworkdayjobs.com/en-US/careers/job/Role_R1/apply/applyManually";
const workdayFile = (id, title, requiredDescription = false) => `
  <div data-automation-id="formField-">
    <div id="${id}-label" data-automation-id="richText">${title}</div>
    <div data-automation-id="${id}-FileUpload" aria-labelledby="${id}-label">
      <div data-automation-id="file-upload-drop-zone">
        <button type="button" data-automation-id="select-files" ${requiredDescription ? `aria-describedby="required-description-${id}"` : ""}>Select files</button>
      </div>
      <input type="file" id="${id}" data-automation-id="file-upload-input-ref" multiple style="display: none">
    </div>
    ${requiredDescription ? `<span id="required-description-${id}">Required</span>` : ""}
  </div>`;
const workdayFileItem = (name, accepted = false) => `
  <div data-automation-id="file-upload-item">
    <span data-automation-id="file-upload-item-name">${name}</span>
    ${accepted ? '<button type="button" data-automation-id="delete-file">Delete</button>' : ""}
  </div>`;

test("Workday drafts only the required supplemental letter and waits for its own upload receipt", async (t) => {
  const h = await documents(
    t,
    workdayFile("attachments", "Resume/CV") +
      workdayFile(
        "question-a",
        "Please upload your Letter of Application/Cover Letter.<abbr title=required>*</abbr>",
        true,
      ) +
      workdayFile("question-b", "Cover Letter") +
      workdayFile("question-c", "Reference Contact Information") +
      workdayFile("question-d", "Additional Documents"),
    undefined,
    undefined,
    workdayUrl,
  );
  const input = h.doc.getElementById("question-a");
  const widget = input.parentElement;
  const optional = h.doc.getElementById("question-d").parentElement;
  optional.insertAdjacentHTML(
    "beforeend",
    workdayFileItem("Cover Letter.pdf", true),
  );
  const fields = () =>
    h.w.JobsControlFields.create(h.doc)
      .scan()
      .filter((row) => row.public.type === "file");
  assert.deepEqual(
    Object.fromEntries(
      Array.from(fields(), ({ node, public: field }) => [
        node.id || "resume",
        field.required,
      ]),
    ),
    {
      "question-a": true,
      "question-b": false,
      "question-c": false,
      "question-d": false,
      resume: false,
    },
  );

  let received;
  let started;
  const start = new Promise((resolve) => {
    started = resolve;
  });
  input.addEventListener("change", () => {
    received = input.files[0];
    widget.insertAdjacentHTML("beforeend", workdayFileItem(received.name));
    input.files = [];
    started();
  });
  const run = h.run();
  await Promise.race([start, run]);
  assert.ok(
    received,
    JSON.stringify(h.notes.map(({ type, detail }) => [type, detail])),
  );
  assert.equal(received.name, "Cover Letter.pdf");
  assert.equal(received.type, "application/pdf");
  assert.deepEqual(h.changes, ["question-a"]);
  assert.equal(h.calls[0].fields.length, 1);
  assert.match(
    h.calls[0].fields[0].question,
    /Cover letter for this specific job/,
  );
  assert.equal(h.calls[0].fields[0].documentDraft, true);
  assert.equal(h.calls[0].documentUploads[0].title, "Cover Letter");
  assert.equal(
    fields().find((row) => row.node === input).public.completion,
    "unconfirmed",
  );
  assert.equal(h.journal().items.length, 0);
  assert.equal(h.clicks(), 0);

  widget.querySelector('[data-automation-id="file-upload-item"]').remove();
  widget.insertAdjacentHTML("beforeend", workdayFileItem(received.name, true));
  await run;
  assert.equal(
    fields().find((row) => row.node === input).public.completion,
    "filled",
  );
  assert.equal(
    h.journal().items[0]?.answer,
    letter,
    JSON.stringify(h.notes.map(({ type, detail }) => [type, detail])),
  );
  assert.equal(h.clicks(), 0);
});

test("Workday reads existing attachments and holds on a rejected required upload", async (t) => {
  const h = await documents(
    t,
    workdayFile("existing", "Cover Letter", true) +
      workdayFile("needed", "Letter of Application", true) +
      workdayFile("optional", "Additional Documents"),
    undefined,
    undefined,
    workdayUrl,
  );
  h.doc
    .getElementById("existing")
    .parentElement.insertAdjacentHTML(
      "beforeend",
      workdayFileItem("Manual letter.pdf", true),
    );
  const input = h.doc.getElementById("needed");
  input.addEventListener("change", () => {
    input.files = [];
    input.parentElement.insertAdjacentHTML(
      "beforeend",
      '<span data-automation-id="inputAlert">Upload failed</span>',
    );
  });
  await h.run();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].fields.length, 1);
  assert.deepEqual(
    h.changes,
    ["needed"],
    JSON.stringify(h.notes.map(({ type, detail }) => [type, detail])),
  );
  assert.equal(h.journal().items.length, 0);
  assert.equal(h.clicks(), 0);
  assert.ok(
    h.notes.some(
      ({ type, detail }) =>
        type === "auto_fill_held" && detail === "document_upload_unconfirmed",
    ),
  );
});

test("required letter as text skips optional blank and existing letters", async (t) => {
  const h = await documents(
    t,
    '<label>Cover letter<textarea required id="letter"></textarea></label><label>Cover letter (optional)<textarea id="optional"></textarea></label><label>Cover Letter<textarea required id="own">Manual</textarea></label>',
  );
  await h.run();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].fields.length, 1);
  assert.match(h.calls[0].fields[0].question, /specific job/);
  assert.equal(h.calls[0].documentUploads, undefined);
  assert.equal(h.value("#letter"), letter);
  assert.equal(h.value("#optional"), "");
  assert.equal(h.value("#own"), "Manual");
  assert.equal(h.clicks(), 0);
  assert.equal(h.journal().items.length, 1);
});
test("required letter PDF and bound transcript use distinct inputs and review contains only the letter", async (t) => {
  const h = await documents(
    t,
    file("resume", "Resume") +
      file("transcript", "Unofficial Transcript *", "hidden") +
      file("cover_letter", "Cover Letter *", 'hidden accept=".pdf,.docx"') +
      file("other", "Portfolio"),
  );
  await h.run();
  assert.deepEqual(h.changes, ["transcript", "cover_letter"]);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].fields.length, 1);
  assert.deepEqual(structuredClone(h.calls[0].documentUploads), [
    { fieldId: h.calls[0].fields[0].fieldId, title: "Cover Letter" },
  ]);
  const [pdf] = h.doc.querySelector("#cover_letter").files;
  assert.equal(pdf.type, "application/pdf");
  assert.equal(pdf.name, "Cover Letter.pdf");
  assert.equal(h.doc.querySelector("#transcript").files[0].name, "grades.pdf");
  assert.equal(h.journal().items[0]?.answer, letter);
  assert.equal(h.clicks(), 0);
  assert.equal(await h.w.JobsAIReview.confirm(), true);
  assert.equal(h.clicks(), 1);
});
test("no AI for optional documents, incompatible formats, or missing transcript", async (t) => {
  const h = await documents(
    t,
    file("cover", "Cover letter") +
      file("t", "Transcript*") +
      file("required", "Cover Letter *", 'accept=".docx"') +
      "<label>Cover Letter<textarea></textarea></label>",
  );
  await h.run(profile);
  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.changes, []);
  assert.equal(h.clicks(), 0);
});
test("a pending upload cannot overwrite a user file or an optional letter", async (t) => {
  const h = await documents(
    t,
    file("cover", "Cover letter", "required") +
      "<label>Cover Letter<textarea required></textarea></label>",
    (doc) => {
      doc.querySelector("#cover").files = [
        new h.w.File(["manual"], "original.pdf"),
      ];
      doc.querySelector("textarea").required = false;
    },
  );
  await h.run();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.changes, []);
  assert.equal(h.value("textarea"), "");
  assert.equal(h.doc.querySelector("#cover").files[0].name, "original.pdf");
});
test("one-page PDF preserves headings and rejects overflow instead of clipping", async () => {
  const result = await PDFDocument.load(
    (await generateDocument({ text: letter, title: "Cover Letter" }, profile))
      .base64,
  );
  assert.equal(result.getPageCount(), 1);
  assert.equal(result.getTitle(), "Cover Letter");
  await assert.rejects(
    generateDocument(
      { text: "many words ".repeat(900), title: "Cover Letter" },
      profile,
    ),
    /does not fit/,
  );
});

test("unknown document types share one batch and review the PDF content by field", async (t) => {
  const text =
    "Scheduling / Design\n\nI built a planner to resolve course conflicts.";
  const h = await documents(
    t,
    file(
      "plan",
      "Describe something you designed *",
      'hidden accept="application/pdf"',
    ) +
      file("letter", "Cover letter *") +
      file("extra", "An optional explanation") +
      file("image", "Photo *", 'accept="image/*"'),
    undefined,
    (field) =>
      confirmedDraft(
        field,
        field.question.includes("something you designed") ? text : letter,
      ),
  );
  await h.run();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].fields.length, 2);
  const [field] = h.calls[0].fields;
  assert.equal(field.type, "textarea");
  assert.match(field.question, /Return unknown/);
  const { fields, formDocument, documentUploads } = h.calls[0];
  assert.doesNotMatch(
    JSON.stringify({ fields, formDocument, documentUploads }),
    /transcriptBase64|resumeBase64|%PDF/,
  );
  assert.deepEqual(h.changes, ["plan", "letter"]);
  assert.equal(
    h.doc.querySelector("#plan").files[0].name,
    "Scheduling Design.pdf",
  );
  assert.equal(
    h.doc.querySelector("#letter").files[0].name,
    "Cover Letter.pdf",
  );
  assert.deepEqual(
    h.journal().items.map((item) => item.answer),
    [text, letter],
  );
  assert.equal(
    h.journal().items[0].question,
    "Describe something you designed *",
  );
  assert.equal(h.clicks(), 0);
});

test("required if-available upload is sent for judgment, missing facts never produce a file", async (t) => {
  const label =
    "Please upload a file containing 2–3 professional or academic references, if available: Choose file";
  const h = await documents(
    t,
    "<label>" + label + '<input id="refs" type="file" required></label>',
    undefined,
    (field) =>
      confirmedAnswer(field, {
        fieldId: field.fieldId,
        kind: "unknown",
        value: null,
        reasonZh: "缺少推荐人信息",
      }),
  );
  await h.run();
  assert.equal(h.calls.length, 1);
  assert.ok(h.calls[0].fields[0].question.endsWith(label));
  assert.deepEqual(h.changes, []);
  assert.equal(h.journal().items.length, 0);
  assert.equal(h.clicks(), 0);
});

test("originals, incompatible uploads and previously attached files never become draft requests", async (t) => {
  const h = await documents(
    t,
    file("one", "Resume/CV *") +
      file("two", "Academic transcript *") +
      file("three", "CV or other attachment *") +
      file("four", "Upload code *", 'accept=".zip"') +
      file("five", "Project example *").replace(
        "</div>",
        '<span data-filename="previous.pdf">previous.pdf</span></div>',
      ) +
      file("resumeUpload", "Supporting file *") +
      file("seven", "Project description (optional)", "required") +
      file("eight", "Project overview: Replace file", "required") +
      file("nine", "Please attach " + "example ".repeat(190) + "*"),
  );
  await h.run(profile);
  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.changes, []);
  assert.equal(h.clicks(), 0);
});

test("a generated document rechecks the live file and accepted format before upload", async (t) => {
  const h = await documents(
    t,
    file("first", "Project overview *") + file("second", "Work history *"),
    (doc) => {
      doc.querySelector("#first").files = [
        new h.w.File(["manual"], "original.pdf"),
      ];
      doc.querySelector("#second").accept = ".zip";
    },
    (field) => confirmedDraft(field, "Project overview\nA course planner."),
  );
  await h.run();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.changes, []);
  assert.equal(h.doc.querySelector("#first").files[0].name, "original.pdf");
  assert.equal(h.clicks(), 0);
});

test("rendering isolates invalid, saved, stale and non-draft answers", async () => {
  const answers = ["bad", "saved", "stale", "plain", "good"].map((fieldId) =>
    confirmedDraft(
      {
        fieldId,
        type: "textarea",
        question: "Describe your work",
        required: true,
        options: [],
      },
      "Design work\nI built a course planner.",
    ),
  );
  answers[0].value = "No document body";
  answers[1].source = "saved";
  answers[2].requestBinding = null;
  answers[3].kind = "answer";
  await renderDocumentAnswers(
    answers,
    answers.map(({ fieldId }) => ({ fieldId, title: "" })),
    profile,
  );
  assert.ok(answers.slice(0, 4).every((answer) => !answer.documentPdf));
  const result = await PDFDocument.load(answers[4].documentPdf.base64);
  assert.equal(result.getTitle(), "Design work");
  assert.equal(result.getPageCount(), 1);
});

test("letters and free-form documents use only black Times text on US Letter", async () => {
  for (const request of [
    { text: letter, title: "Cover Letter" },
    { text: "Selected Work\nA course planner." },
  ]) {
    const { base64 } = await generateDocument(request, profile);
    const pdf = await PDFDocument.load(base64);
    const [page] = pdf.getPages();
    assert.deepEqual(page.getSize(), { width: 612, height: 792 });
    const commands = Buffer.from(
      decodePDFRawStream(page.node.Contents().lookup(0, PDFRawStream)).decode(),
    ).toString("ascii");
    assert.match(commands, /Times-Bold/);
    assert.match(commands, /Times-Roman/);
    assert.doesNotMatch(commands, /\b(?:rg|RG|k|K|G|S|Do)\b/);
    const fills = commands.split("\n").filter((line) => line.endsWith(" g"));
    assert.ok(fills.length >= 3);
    assert.ok(fills.every((line) => line === "0 g"));
  }
});
