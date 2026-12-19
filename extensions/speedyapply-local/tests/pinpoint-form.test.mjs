import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { chooseAnswer } from "./helpers/choose-answer.mjs";

const title = (text) =>
  `<label class="external-form__label"><span class="external-form__label--title external-form__label--required">${text}</span></label>`;
const combo = `<div class="react-select"><div class="react-select__control"><span class="react-select__placeholder">Select</span><input role="combobox" aria-expanded="false"></div></div>`;
const mirror =
  '<select hidden class="hide-at-sm-block"><option value="">Select</option><option>A</option><option>B</option></select>';
const page = async (t, body, host = "demo.pinpointhq.com") => {
  const p = await adapterPage(t, {
    site: "pinpoint",
    url: "https://" + host + "/en/postings/abc/applications/new",
    html: `<form id="application-form"><fieldset id="application-fieldset-questions"><legend>3. Questions</legend><div id="Shared::Form::Questions::Singleselect-react-component-demo">${body}</div></fieldset></form>`,
  });
  const reader = p.w.JobsControlFields.create(
    p.doc,
    () => p.doc.querySelector("form"),
    { write: true },
  );
  return {
    ...p,
    reader,
    fields: () => Array.from(reader.scan(), (r) => r.public),
  };
};
for (const host of ["demo.pinpointhq.com", "careers.example.test"])
  test(
    "Pinpoint local labels and independent requiredness on " + host,
    async (t) => {
      const p = await page(
        t,
        title("Region") +
          combo +
          mirror +
          title("Start window") +
          combo +
          mirror +
          title("Residence") +
          '<input placeholder="City">' +
          title("Available now?") +
          '<div><input type="radio" name="one" aria-label="Yes"><input type="radio" name="one" aria-label="No"></div>' +
          [2, 3]
            .map(
              (i) =>
                `<div id="Shared::Form::Jobpreferences-react-component-${i}"><h3>Choice ${i}</h3><div><label class="external-form__label">Location</label>${combo}</div></div>`,
            )
            .join(""),
        host,
      );
      assert.equal(p.w.JobsPlatformConfig.detect(p.doc).id, "pinpoint");
      const fields = p.fields();
      assert.deepEqual(fields.map((f) => f.question).sort(), [
        "Available now?",
        "Choice 2 — Location",
        "Choice 3 — Location",
        "Region",
        "Residence",
        "Start window",
      ]);
      for (const f of fields) {
        assert.equal(f.requiredKnown, true);
        assert.equal(f.required, !f.question.startsWith("Choice"));
        if (!f.required) {
          assert.equal(f.supplement, false);
          assert.equal(p.w.JobsControlFields.blocksCompletion(f), false);
        }
      }
      const row = p.reader
        .scan()
        .find((r) => r.public.question === "Start window");
      assert.deepEqual(
        Array.from(await p.reader.readOptions(row), (o) => o.label),
        ["A", "B"],
      );
      row.node.querySelector("input").onkeydown = (e) => {
        if (e.key !== "ArrowDown") return;
        const menu = p.doc.createElement("div");
        menu.className = "react-select__menu";
        menu.innerHTML = '<div class="react-select__option">B</div>';
        row.node.parentElement.append(menu);
        menu.firstChild.onclick = () => {
          const el = row.node.firstChild;
          el.className = "react-select__single-value";
          el.textContent = "B";
          menu.remove();
        };
      };
      assert(await chooseAnswer(row.node, "B", { timeout: 100 }));
      assert.equal(
        p.fields().find((f) => f.question === "Start window").filled,
        true,
      );
      assert.equal(
        p.fields().find((f) => f.question === "Region").filled,
        false,
      );
    },
  );
test("Pinpoint incomplete date only blocks missing part; a complete rejected date still blocks", async (t) => {
  const p = await page(
    t,
    title("Finish date") +
      '<div class="date-select">' +
      ["Day", "Month", "Year"]
        .map(
          (part, i) =>
            `<select class="date-select__field" aria-label="Finish date - ${part}" aria-describedby="msg" aria-invalid="true"><option value="">${part}</option><option ${i ? "selected" : ""}>${[12, 5, 2028][i]}</option></select>`,
        )
        .join("") +
      "</div>",
  );
  assert.deepEqual(
    p.fields().map((f) => [f.question, f.invalid]),
    [
      ["Finish date - Day", true],
      ["Finish date - Month", false],
      ["Finish date - Year", false],
    ],
  );
  p.doc.querySelector("select").selectedIndex = 1;
  assert(p.fields().every((f) => f.invalid));
});
for (const outcome of ["accepted", "unconfirmed", "existing"])
  test("Pinpoint CV only, " + outcome, async (t) => {
    const p = await page(
      t,
      ["cover_letter", "cv"]
        .map(
          (key) =>
            `<div><div class="external-form__label"><span class="${key === "cv" ? "external-form__label--required" : ""}">${key}</span><p>Accepted .pdf</p></div><div><div class="file-field"><input type="file" name="application_form[application][${key}]"><span>Attach</span></div></div></div>`,
        )
        .join(""),
    );
    const [cover, cv] = p.doc.querySelectorAll("input");
    Object.defineProperty(cv, "files", { value: [], writable: true });
    p.w.DataTransfer = class {
      files = [];
      items = { add: (file) => this.files.push(file) };
    };
    const current = {
      ...profile,
      resumeData: { fileName: "Fixture.pdf", resumeBase64: "JVBERg==" },
    };
    let uploads = 0;
    if (outcome === "existing")
      cv.nextElementSibling.textContent = "Previous.pdf";
    cv.onchange = () => {
      uploads++;
      if (outcome === "accepted")
        p.w.setTimeout(() => {
          cv.nextElementSibling.textContent = cv.files[0].name;
        }, 10);
    };
    const fill = () =>
      p.w.JobsFormPipeline.within(
        {
          root: p.doc.querySelector("form"),
          ledger: p.w.JobsFormPipeline.ledger(p.doc.querySelector("form")),
          canProceed: () => true,
        },
        () =>
          p.w.pinpointFillApplication(
            current,
            () => true,
            p.doc.querySelector("form"),
          ),
      );
    const result = await fill();
    assert.equal(
      result?.hold,
      outcome === "unconfirmed" ? "resume_upload_unconfirmed" : undefined,
    );
    if (outcome === "accepted") await fill();
    assert.equal(uploads, outcome === "existing" ? 0 : 1);
    assert.equal(cover.files.length, 0);
    assert.deepEqual(
      p.fields().map((f) => [f.question, f.required, f.filled]),
      [
        ["cover_letter", false, false],
        ["cv", true, outcome !== "unconfirmed"],
      ],
    );
  });

test("Pinpoint single CV ignores the section legend and file selection alone holds navigation", async (t) => {
  const p = await page(
    t,
    title("Required document") +
      '<div class="file-field"><input type="file" id="application_form[application][cv]"><span>Attach</span></div><button type="button">Submit application</button>',
  );
  const current = {
    ...profile,
    resumeData: { fileName: "Fixture.pdf", resumeBase64: "JVBERg==" },
  };
  const input = p.doc.querySelector("input");
  let clicks = 0;
  p.doc.querySelector("button").onclick = () => clicks++;
  p.w.jobsUploadResume = (_resume, find) => {
    assert.equal(find(), input);
    Object.defineProperty(input, "files", { value: [{ name: "Fixture.pdf" }] });
    return input;
  };
  await p.fill(
    (w, live) =>
      w.pinpointFillApplication(current, live, p.doc.querySelector("form")),
    { current, action: "submit", selector: "button" },
  );
  assert.equal(input.files.length, 1);
  assert.equal(p.fields()[0].question, "Required document");
  assert.equal(p.fields()[0].filled, false);
  assert.equal(clicks, 0);
  assert(p.phases.includes("resume-save-unconfirmed"), p.phases.join(","));
});
