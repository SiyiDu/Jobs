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
