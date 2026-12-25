import { JobsControlFields } from "../src/custom/control-fields.js";
import { completionIssues } from "../src/custom/completion-issues.js";
import { JobsPlatformConfig } from "../src/custom/platform-config.js";
import { JobsProfileAnswers } from "../src/custom/profile-answers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

function fixture(html) {
  const window = new JSDOM(`<form>${html}</form>`, {
    url: "https://ats.rippling.com/fixture/jobs/example/apply",
  }).window;
  const root = window.document.querySelector("form");
  return {
    window,
    root,
    reader: JobsControlFields.create(window.document, () => root, {
      write: true,
    }),
  };
}

test("an observed selected location survives popup removal but a later query does not", () => {
  const f = fixture(
    '<div data-testid="field"><div id="place-label">Location*</div><div data-testid="location"><input aria-labelledby="place-label" aria-required="true" aria-controls="places" value="Example City"><ul id="places" role="listbox"><li role="option" aria-selected="true">Example City</li></ul></div></div>',
  );
  try {
    const row = f.reader.scan()[0];
    assert.equal(row.public.completion, "filled");
    f.root.querySelector("ul").remove();
    assert.equal(
      f.reader.response(f.reader.scan()[0])?.response,
      "Example City",
    );
    row.node.value = "Another City";
    row.node.dispatchEvent(new f.window.Event("input", { bubbles: true }));
    assert.equal(f.reader.response(f.reader.scan()[0]), null);
    assert.equal(f.reader.scan()[0].public.completion, "unconfirmed");
  } finally {
    f.window.close();
  }
});

test("modern Rippling exposes the required Location and commits its localized suggestion", async () => {
  const window = new JSDOM(
    '<form><button type="submit">Subscribe</button></form>' +
      '<form id="application"><div data-testid="field"><label>First name<input data-input="first_name" value="Example"></label></div>' +
      '<div data-testid="field"><label for="location">Location *</label>' +
      '<div data-testid="location"><input id="location" required></div></div>' +
      '<button type="submit" disabled>Apply</button></form>',
    { url: "https://ats.rippling.com/fixture/jobs/example/apply" },
  ).window;
  try {
    const { document } = window;
    const root = JobsPlatformConfig.root(document, "rippling");
    assert.equal(root?.id, "application");
    const reader = JobsControlFields.create(document, () => root, {
      write: true,
    });
    const node = root.querySelector("#location");
    const submit = root.querySelector("button");
    assert.equal(
      JobsPlatformConfig.formStep(document, "rippling")?.target,
      submit,
    );
    assert.equal(
      JobsPlatformConfig.navigation(document, "rippling", "submit"),
      null,
    );
    const [issue] = completionIssues(
      reader.scan(),
      JobsControlFields.blocksCompletion,
    );
    assert.match(issue.question, /^Location/);
    assert.equal(issue.reason, "required-empty");

    const place = "Oakland, California, 美国";
    let selected = false;
    node.addEventListener("input", () => {
      const suggestions = document.createElement("ul");
      for (const label of ["Oakland, Oregon, 美国", place]) {
        const option = suggestions.appendChild(document.createElement("li"));
        option.textContent = label;
        option.addEventListener("click", () => {
          selected = true;
          node.value = label;
          suggestions.remove();
          submit.disabled = false;
        });
      }
      node.parentElement.append(suggestions);
    });
    const spec = JobsProfileAnswers.locationSpec(
      { city: "Oakland", state: "CA", country: "United States" },
      ["en", "zh-CN"],
    );
    assert.equal(
      await JobsControlFields.chooseSpec(node, spec, { root }),
      node,
    );
    assert.equal(selected, true);
    assert.equal(node.value, place);
    assert.equal(
      reader.scan().find((row) => row.node === node).public.completion,
      "filled",
    );
    assert.equal(
      JobsPlatformConfig.navigation(document, "rippling", "submit"),
      submit,
    );
  } finally {
    window.close();
  }
});

test("Rippling accepts the same phone number after its input mask formats it", async () => {
  const f = fixture(
    '<label for="phone">Phone number</label><input id="phone" data-input="phone_number" type="tel" required>',
  );
  try {
    const phone = f.root.querySelector("#phone");
    phone.addEventListener("input", () => {
      phone.value = phone.value.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3");
    });
    assert.equal(
      await JobsControlFields.chooseSpec(phone, "2025550100", { root: f.root }),
      phone,
    );
    assert.equal(phone.value, "202-555-0100");
  } finally {
    f.window.close();
  }
});

test("Rippling reads a required radio group's heading separately from its choices", async () => {
  const question =
    "Will you now or in the future require visa sponsorship for employment at Example?";
  const f = fixture(`
    <div>
      <div><p>${question}</p></div>
      <div data-testid="field"><div>
        <div data-testid="customQuestions.example.sponsorship" role="radiogroup">
          <div role="radio" aria-checked="false" aria-labelledby="yes-caption">
            <input type="radio" name="sponsorship" aria-hidden="true" hidden>
            <div id="yes-caption"><p>Yes</p></div>
          </div>
          <div role="radio" aria-checked="false" aria-labelledby="no-caption">
            <input type="radio" name="sponsorship" aria-hidden="true" hidden>
            <div id="no-caption"><p>No</p></div>
          </div>
        </div>
      </div></div>
    </div>
    <div>
      <div><p>Additional information</p></div>
      <div data-testid="field"><input data-testid="customQuestions.example.details"></div>
    </div>`);
  try {
    const marker = f.window.document.createElement("div");
    f.root.querySelector("p").append(marker);
    const getComputedStyle = f.window.getComputedStyle.bind(f.window);
    f.window.getComputedStyle = (node, pseudo) =>
      node === marker && pseudo === "::after"
        ? { content: '"*"' }
        : getComputedStyle(node, pseudo);

    const [row, details] = f.reader.scan();
    const options = row.public.options.map(({ label }) => label);
    assert.equal(row.public.question, question);
    assert.deepEqual(options, ["Yes", "No"]);
    assert.equal(row.public.required, true);
    assert.equal(row.public.completion, "required-empty");
    assert.equal(details.public.question, "Additional information");
    assert.equal(details.public.required, false);

    const profile = {
      addressData: { country: "United States" },
      applicationData: { sponsorshipFuture: true },
    };
    const answer = JobsProfileAnswers.resolve(question, profile, {
      questionType: "sponsorship",
      options,
    });
    const selection = JobsProfileAnswers.select(answer, options);
    assert.equal(selection, "Yes");
    const yes = row.node.querySelector('[aria-labelledby="yes-caption"]');
    yes.addEventListener("click", () =>
      yes.setAttribute("aria-checked", "true"),
    );
    assert.equal(
      await JobsControlFields.chooseSpec(row.node, selection, { root: f.root }),
      row.node,
    );
    assert.equal(f.reader.response(f.reader.scan()[0])?.response, "Yes");
  } finally {
    f.window.close();
  }
});

test("Rippling keeps a described radio group and its neighboring SMS consent separate", () => {
  const options = ["A", "B", "C", "D", "None of the above"];
  const question = "Which credential do you hold?";
  const instructions = "If you choose A, attach supporting documentation.";
  const smsQuestion = "Check Yes or No to receive text message updates.";
  const f = fixture(`
    <div>
      <div><div><p>${question}</p></div><div><div class="ATS_htmlPreview"><p>${instructions}</p></div></div></div>
      <div data-testid="field"><div>
        <div data-testid="customQuestions.example.credentials" role="radiogroup">
          ${options
            .map(
              (label) =>
                `<div role="radio" aria-checked="false">${label}</div>`,
            )
            .join("")}
        </div>
        <div data-testid="screen-reader-only"></div>
      </div></div>
      <div><button type="button">Clear selection</button></div>
    </div>
    <div>
      <p>Check <strong>Yes</strong> or <strong>No</strong> to receive text message updates.</p>
      <div data-testid="field"><div>
        <div role="radiogroup" data-testid="sms_opt_in">
          <div role="radio" aria-checked="false">Yes</div>
          <div role="radio" aria-checked="false">No</div>
        </div>
        <div data-testid="screen-reader-only"></div>
      </div></div>
    </div>`);
  try {
    const marker = f.window.document.createElement("div");
    f.root.querySelector("p").append(marker);
    const getComputedStyle = f.window.getComputedStyle.bind(f.window);
    f.window.getComputedStyle = (node, pseudo) =>
      node === marker && pseudo === "::after"
        ? { content: '"*"' }
        : getComputedStyle(node, pseudo);

    const [credential, sms] = f.reader.scan();
    assert.equal(credential.public.question, question);
    assert.equal(credential.reviewDescription, instructions);
    assert.ok(credential.description.includes(instructions));
    assert.deepEqual(
      credential.public.options.map(({ label }) => label),
      options,
    );
    assert.equal(credential.public.required, true);

    assert.equal(sms.public.question, smsQuestion);
    assert.deepEqual(
      sms.public.options.map(({ label }) => label),
      ["Yes", "No"],
    );
    assert.equal(sms.public.supported, true);
    assert.equal(sms.public.required, false);
  } finally {
    f.window.close();
  }
});
