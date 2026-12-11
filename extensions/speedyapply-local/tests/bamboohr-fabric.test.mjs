import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { completionIssues } from "../src/custom/completion-issues.js";

function selectField(name, label, { required = false, selected = "" } = {}) {
  return `<label for="${name}">${label}</label><div class="fab-Select">
    <div><div class="fab-SelectToggle__container">
      <button type="button" data-menu-id="menu-${name}" aria-haspopup="listbox" aria-expanded="false" aria-label="${label} ${selected || "–Select–"}">
        <span class="fab-SelectToggle__${selected ? "content" : "placeholder"}">${selected || "–Select–"}</span>
      </button>
    </div></div>
    <select id="${name}" name="${name}" aria-hidden="true" ${required ? "required" : ""}><option value="${selected ? "1" : ""}"></option></select>
  </div>`;
}

function installMenu(doc, field, labels) {
  const select = doc.getElementById(field);
  const button = select.parentElement.querySelector("button");
  const caption = select.labels[0].textContent;
  let opens = 0;
  button.addEventListener("click", (event) => {
    if (event.detail !== 1) return;
    const menu = doc.getElementById(button.dataset.menuId);
    if (menu) {
      menu.remove();
      button.setAttribute("aria-expanded", "false");
      return;
    }
    opens++;
    const list = doc.createElement("div");
    list.id = button.dataset.menuId;
    list.setAttribute("role", "listbox");
    for (const [index, label] of labels.entries()) {
      const option = doc.createElement("div");
      option.setAttribute("role", "option");
      option.textContent = label;
      option.onclick = () => {
        select.options[0].value = String(index + 1);
        button.firstElementChild.className = "fab-SelectToggle__content";
        button.firstElementChild.textContent = label;
        button.setAttribute("aria-label", caption + " " + label);
        list.remove();
        button.setAttribute("aria-expanded", "false");
      };
      list.append(option);
    }
    doc.body.append(list);
    button.setAttribute("aria-expanded", "true");
  });
  return () => opens;
}

test("Fabric bindings, side-panel options and completion use the selected label and native requiredness", async (t) => {
  const h = await adapterPage(t, {
    site: "bamboohr",
    url: "https://fixture.bamboohr.com/careers/1",
    html:
      "<form>" +
      selectField("state.value", "Region", { required: true }) +
      selectField("countryId.value", "Country", {
        required: true,
        selected: profile.addressData.country,
      }) +
      selectField("educationLevelId", "Education") +
      "</form>",
  });
  const countryOpens = installMenu(h.doc, "countryId.value", [
    profile.addressData.country,
  ]);
  installMenu(h.doc, "state.value", ["Arizona", profile.addressData.state]);
  installMenu(h.doc, "educationLevelId", ["Secondary", "College"]);
  const reader = h.w.JobsControlFields.create(
    h.doc,
    () => h.doc.querySelector("form"),
    { write: true },
  );
  const issues = () =>
    completionIssues(reader.scan(), h.w.JobsControlFields.blocksCompletion);
  const row = (label) => reader.scan().find((r) => r.public.question === label);
  assert.deepEqual(
    Array.from(issues(), (x) => x.question),
    ["Region"],
  );
  assert.equal(row("Education").public.requiredKnown, true);
  assert.equal(row("Education").public.required, false);
  await h.w.bamboohrFillApplication(profile);
  assert.equal(countryOpens(), 0);
  assert.equal(
    reader.response(row("Country")).response,
    profile.addressData.country,
  );
  assert.equal(
    reader.response(row("Region")).response,
    profile.addressData.state,
  );
  assert.equal(
    h.notes.filter((n) => n.type === "auto_binding_failed").length,
    0,
  );
  assert.deepEqual(
    Array.from(await reader.readOptions(row("Education")), (o) => o.label),
    ["Secondary", "College"],
  );
  assert.equal(h.doc.querySelector('[role="listbox"]'), null);
  await reader.apply(row("Education"), "College");
  assert.equal(reader.response(row("Education")).response, "College");
  assert.equal(issues().length, 0);
});

test("a partial Fabric date stays on the completion list until the page retains a complete date", async (t) => {
  const h = await adapterPage(t, {
    site: "bamboohr",
    url: "https://fixture.bamboohr.com/careers/1",
    html: '<form><div class="fabInternal-DatePickerInput"><label class="Mui-required" for="when">Start date<span aria-hidden="true"> *</span></label><input type="text" id="when" placeholder="mm/dd/yyyy" value="02/dd/yyyy"></div></form>',
  });
  const reader = h.w.JobsControlFields.create(
    h.doc,
    () => h.doc.querySelector("form"),
    { write: true },
  );
  const row = () => reader.scan()[0];
  const input = h.doc.getElementById("when");
  assert.equal(row().public.type, "date");
  assert.equal(row().public.filled, false);
  assert.equal(row().public.required, true);
  assert.equal(reader.response(row()), null);
  assert.equal(
    completionIssues(reader.scan(), h.w.JobsControlFields.blocksCompletion)[0]
      .reason,
    "invalid",
  );
  // The widget accepts its display format, and leaves a partial mask on other input.
  input.addEventListener("input", () => {
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(input.value)) input.value = "02/dd/yyyy";
  });
  await reader.apply(row(), "2032-02-29");
  assert.equal(input.value, "02/29/2032");
  assert.equal(reader.response(row()).response, "2032-02-29");
  assert.equal(reader.state().ready, true);
});
