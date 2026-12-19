import assert from "node:assert/strict";
import test from "node:test";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const url = "https://careers.example.test/careers/apply?pid=123";

function combobox(id, label, value = "") {
  return `<label id="${id}-label">${label}</label>
    <div data-test-id="${id}" class="select-module_select-wrapper__fixture">
      <div><div>
        <input id="${id}" role="combobox" aria-required="true"
          class="select-module_select-input__fixture" aria-expanded="false"
          aria-labelledby="${id}-label" aria-controls="${id}-list" value="${value}">
      </div></div>
    </div>`;
}

function mountOptions(doc, input, labels) {
  const listId = input.getAttribute("aria-controls");
  input.onclick = () => {
    if (doc.getElementById(listId)) return;
    const menu = doc.createElement("ul");
    menu.id = listId;
    menu.setAttribute("role", "listbox");
    for (const label of labels) {
      const option = doc.createElement("button");
      option.type = "button";
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(input.value === label));
      option.textContent = label;
      option.onclick = () => {
        input.value = label;
        input.setAttribute("aria-expanded", "false");
        menu.remove();
      };
      menu.append(option);
    }
    doc.body.append(menu);
    input.setAttribute("aria-expanded", "true");
  };
  input.onkeydown = (event) => {
    if (event.key !== "Escape") return;
    doc.getElementById(listId)?.remove();
    input.setAttribute("aria-expanded", "false");
  };
}

test("branded Eightfold applies Profile answers through its own listbox and groups SmartApply checkboxes", async (t) => {
  const { w, doc, fill } = await adapterPage(t, {
    site: "eightfold",
    url,
    html: `<main id="EFSmartApplyContainer"><div class="applyFormContainer-fixture"><form>
      ${combobox("phone-country-code", "Phone country code", "(+1) Canada")}
      ${combobox("country", "Country")}
      <label for="city">City</label><input id="city" data-test-id="_____city" aria-required="true">
      <legend id="interest-legend">Which areas interest you? Please select all that apply.</legend>
      <div id="interest" role="group" aria-labelledby="interest-legend" data-test-id="interest"
        class="checkbox-module_checkbox-group__fixture">
        <div><input type="checkbox" name="interest" id="first" aria-label="First" aria-required="true">
          <label for="first">First</label></div>
        <div><input type="checkbox" name="interest" id="second" aria-label="Second" aria-required="true">
          <label for="second">Second</label></div>
      </div>
      <label><input type="checkbox" required checked>Independent acknowledgement</label>
    </form></div></main>
    <ul role="listbox"><li><button role="option" id="unrelated">United States</button></li></ul>`,
  });
  const $ = (id) => doc.getElementById(id);
  mountOptions(doc, $("phone-country-code"), [
    "(+1) Canada",
    "(+1) United States",
  ]);
  mountOptions(doc, $("country"), ["Canada", "United States"]);
  $("unrelated").onclick = () => assert.fail("sibling listbox selected");
  const reader = w.JobsControlFields.create(
    doc,
    () => doc.querySelector("form"),
    { write: true },
  );
  const field = (id) => reader.scan().find((row) => row.node === $(id));
  const options = await reader.readOptions(field("phone-country-code"));
  assert.deepEqual(
    Array.from(options, (option) => option.label),
    ["(+1) Canada", "(+1) United States"],
  );
  assert.equal(field("phone-country-code").raw, "(+1) Canada");
  assert.equal($("phone-country-code").getAttribute("aria-expanded"), "false");

  await fill((page) => page.eightfoldFillAlternateApplication(profile));
  assert.equal($("country").value, "United States");
  assert.equal(field("country").raw, "United States");
  assert.equal($("city").value, profile.addressData.city);
  assert.equal($("phone-country-code").value, "(+1) Canada");
  assert.deepEqual(Array.from(reader.scan(), (row) => row.public.type).sort(), [
    "checkbox",
    "combobox",
    "combobox",
    "select-multiple",
    "text",
  ]);
  const group = field("interest");
  assert.equal(group.public.required, true);
  assert.equal(
    group.public.question,
    "Which areas interest you? Please select all that apply.",
  );
  await reader.apply(group, [group.public.options[1].value]);
  assert.deepEqual(Array.from(field("interest").raw), ["Second"]);
  assert.equal($("first").checked, false);
  assert.equal($("second").checked, true);
  assert.equal(reader.state().ready, true);
});

for (const attached of [false, true])
  test(`SmartApply fills the current form with resume attached=${attached}`, async (t) => {
    const uploaded =
      '<span class="upload-module_upload-list-item-name__fixture">existing.pdf</span>';
    const { w, doc } = await adapterPage(t, {
      site: "eightfold",
      url,
      html: `<div id="EFSmartApplyContainer"><div class="applyFormContainer-fixture"><form>
        <div class="upload-resume-focus-target">
          <span class="upload-resume-dropzone"><input type="file" id="resume"></span>
          ${attached ? uploaded : ""}
        </div>
        <input type="file" id="work-sample">
        <button type="submit" data-test-id="submitApplicationButton">Apply</button>
      </form></div></div>`,
    });
    const uploads = [];
    w.jobsUploadResume = (_file, find) => {
      uploads.push(find().id);
      doc
        .querySelector(".upload-resume-focus-target")
        .insertAdjacentHTML("beforeend", uploaded);
    };
    let advance;
    const started = new Promise((resolve) => (advance = resolve));
    w.JobsAutomatic = { ...w.JobsAutomatic, advance };
    await w.eightfoldRunApplication({
      setMessage: () => {},
      getProfile: async () => ({
        ...profile,
        resumeData: { resumeBase64: "Zml4dHVyZQ==" },
      }),
      autofillSettings: {},
      ctx: {},
    });
    const step = await started;
    assert.equal(step.root, doc.querySelector("form"));
    assert.equal(doc.querySelector(step.selector).type, "submit");
    assert.deepEqual(uploads, attached ? [] : ["resume"]);
  });
