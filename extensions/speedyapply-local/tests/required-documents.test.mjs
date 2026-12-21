import test from "node:test";
import assert from "node:assert/strict";

import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { confirmedDraft, confirmedAnswer } from "./helpers/verified-answer.mjs";
import { renderDocumentAnswers } from "../src/custom/document-pdf.js";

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
  {
    url = "https://job-boards.greenhouse.io/example/jobs/123",
    site,
    waitCap,
  } = {},
) {
  const h = await adapterPage(t, {
    html:
      "<form>" +
      html +
      '<button type="button" id="submit">Submit</button></form>',
    url,
    site,
    waitCap,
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
    if (message.type === "jobs:drafts")
      return { data: await send(message.action, message) };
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

test("Workday reads existing attachments and holds on a rejected required upload", async (t) => {
  const h = await documents(
    t,
    workdayFile("existing", "Cover Letter", true) +
      workdayFile("needed", "Letter of Application", true) +
      workdayFile("optional", "Additional Documents"),
    undefined,
    undefined,
    { url: workdayUrl },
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

test("Workday starts all three questionnaire pages and uploads the required cover letter", async (t) => {
  const steps = [
    "applyFlowPrimaryQuestionsPage",
    "applyFlowSecondaryQuestionsPage",
    "applyFlowSupplementaryQuestionsPage",
  ];
  const questionPage = (step, content) =>
    `<div data-automation-id="${step}">${content}</div>`;
  const existingAnswer =
    "<label>Question<textarea required>Answered</textarea></label>";
  const uploadLabel = "Please attach your Cover Letter as a PDF.*";
  const h = await documents(
    t,
    `<div data-automation-id="applyFlowPage">
       <div id="questions">${questionPage(steps[0], existingAnswer)}</div>
       <button type="button" data-automation-id="pageFooterNextButton">Save and Continue</button>
     </div>`,
    undefined,
    undefined,
    { url: workdayUrl, site: "workday", waitCap: 4000 },
  );
  const next = h.doc.querySelector(
    '[data-automation-id="pageFooterNextButton"]',
  );
  const questions = h.doc.querySelector("#questions");
  let advances = 0;
  let uploads = 0;
  next.onclick = () => {
    advances++;
    if (advances === 1)
      questions.innerHTML = questionPage(steps[1], existingAnswer);
    if (advances !== 2) return;
    questions.innerHTML = questionPage(
      steps[2],
      workdayFile("cover-letter", uploadLabel, true),
    );
    const input = questions.querySelector("#cover-letter");
    Object.defineProperty(input, "files", { writable: true, value: [] });
    input.addEventListener("change", () => {
      uploads++;
      input.parentElement.insertAdjacentHTML(
        "beforeend",
        workdayFileItem(input.files[0].name, true),
      );
    });
  };
  const observed = h.w.JobsAutomatic.observe({
    autofillSettings: { autoClickNextPage: true },
    accountSettings: {},
    setMessage: (phase) => h.phases.push(phase),
    getProfile: async () => profile,
  });
  await h.w.workdayRunApplication(observed);
  const finished = await h.w.JobsDOMWait.until(
    () =>
      h.notes.filter(({ type }) => type === "auto_step_finished").length ===
      steps.length,
    { timeout: 4000, interval: 25 },
  );
  assert.deepEqual(
    h.notes
      .filter(({ type }) => type === "auto_step_started")
      .map(({ detail }) => JSON.parse(detail).step),
    steps,
  );
  assert.equal(
    finished,
    true,
    JSON.stringify({
      phases: h.phases,
      events: h.notes.map(({ type, detail }) => [type, detail]),
      uploads,
    }),
  );
  assert.equal(advances, 3);
  assert.equal(uploads, 1);
  assert.equal(h.calls.length, 1);
  assert.ok(h.calls[0].fields[0].question.endsWith(uploadLabel));
  assert.deepEqual(structuredClone(h.calls[0].documentUploads), [
    { fieldId: h.calls[0].fields[0].fieldId, title: "Cover Letter" },
  ]);
  const [pdf] = questions.querySelector("#cover-letter").files;
  assert.equal(pdf.type, "application/pdf");
  assert.equal(pdf.name, "Cover Letter.pdf");
  assert.equal(h.journal().items[0]?.answer, letter);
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

test("a generated document rechecks the live file and accepted format before upload", async (t) => {
  const h = await documents(
    t,
    file("first", "Project overview *") +
      file("second", "Work history *") +
      "<label>Cover Letter<textarea required></textarea></label>",
    (doc) => {
      doc.querySelector("#first").files = [
        new h.w.File(["manual"], "original.pdf"),
      ];
      doc.querySelector("#second").accept = ".zip";
      doc.querySelector("textarea").required = false;
    },
    (field) => confirmedDraft(field, "Project overview\nA course planner."),
  );
  await h.run();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.changes, []);
  assert.equal(h.doc.querySelector("#first").files[0].name, "original.pdf");
  assert.equal(h.value("textarea"), "");
  assert.equal(h.clicks(), 0);
});
