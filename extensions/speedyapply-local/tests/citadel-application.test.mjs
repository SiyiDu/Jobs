import assert from "node:assert/strict";
import test from "node:test";
import { careerPostingHint } from "../source/configuration.js";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const posting =
  "https://www.citadelsecurities.com/careers/details/campus-role/";
const control = (label) => `<button data-button type="button">
  <span aria-hidden="true">${label}</span>
  <span data-btn-site-label-default>${label}</span>
</button>`;
const application = (body = "") => `<form data-job-application-form>
  <div data-form-field>
    <label data-form-field-label for="first">First Name<span aria-hidden="true">*</span></label>
    <input id="first" name="firstName">
  </div>
  <label>Email <input name="email" type="email"></label>
  ${body}
  <button type="submit" data-button>Submit Application</button>
</form>`;

test("Citadel claims the posting button once and starts a fresh form session at the same URL", async (t) => {
  const { w, doc } = await adapterPage(t, {
    url: posting,
    html:
      control("Start Application") +
      `<article data-career-details-header>${control("Start Application")}</article>`,
  });
  const route = w.jobsAdapterRoutes.find((adapter) =>
    adapter.pattern?.test(posting),
  );
  assert.equal(route.id, "citadel");
  assert(careerPostingHint(posting));
  assert(careerPostingHint(posting.replace("citadelsecurities", "citadel")));
  assert(!careerPostingHint(posting.replace(".com/", ".com.invalid/")));
  assert(!careerPostingHint(new URL("/careers/", posting).href));
  const calls = [];
  w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "jobs:application-run") calls.push(message.action);
    return { data: { ok: true } };
  };
  doc.body.firstElementChild.onclick = () =>
    assert.fail("clicked unrelated button");
  const article = doc.querySelector("article");
  article.querySelector("button").onclick = () => {
    assert.deepEqual(calls, ["enter"]);
    article.innerHTML = application();
  };
  let restarted = 0;
  await w.jobsOpenApplication(route.entry, {
    setMessage() {},
    restart() {
      restarted++;
    },
  });
  assert.equal(w.location.href, posting);
  assert.equal(restarted, 1);
  assert.equal(w.jobsEntryStage(route.entry), null);
  assert.deepEqual(calls, ["enter"]);
});

test("Citadel reads the real dropdown caption and writes ARIA checkboxes as one question", async (t) => {
  const { w, doc } = await adapterPage(t, {
    url: posting,
    html: `<article data-career-details-header>${application(`
      <div data-form-field>
        <label for="degree" data-form-field-label>Degree<span aria-hidden="true">*</span></label>
        <div data-dropdown-mode-wrapper>
          <button id="degree" type="button" role="combobox" aria-label="Dropdown trigger" data-dropdown-trigger>
            <span data-dropdown-value>Select an option</span>
          </button>
          <select aria-hidden="true" tabindex="-1"><option value=""></option><option value="b">Bachelors</option></select>
        </div>
      </div>
      <div data-form-field>
        <label for="languages" data-form-field-label>Programming languages<span aria-hidden="true">*</span></label>
        <div id="languages" role="group" aria-label="Programming languages">
          ${["Python", "Java"]
            .map(
              (label) => `
            <div data-form-field>
              <button id="${label}" type="button" role="checkbox" aria-checked="false" data-form-field-checkbox></button>
              <input tabindex="-1" aria-hidden="true" type="checkbox">
              <label for="${label}">${label}</label>
            </div>`,
            )
            .join("")}
        </div>
      </div>
    `)}</article>`,
  });
  const form = doc.querySelector("form");
  const reader = w.JobsControlFields.create(doc, () => form, { write: true });
  const read = (question) =>
    reader.scan().find((row) => row.public.question === question);
  assert.deepEqual(
    Array.from(reader.scan(), (row) => row.public.question),
    ["First Name", "Email", "Degree", "Programming languages"],
  );
  assert.equal(read("Degree").public.completion, "required-empty");
  assert.equal(
    read("Programming languages").public.completion,
    "required-empty",
  );
  const backing = form.querySelector("select");
  backing.onchange = () => {
    form.querySelector("[data-dropdown-value]").textContent =
      backing.selectedOptions[0].label;
  };
  await reader.apply(read("Degree"), "Bachelors");
  assert.equal(read("Degree").raw, "Bachelors");
  assert.equal(backing.value, "b");
  const group = read("Programming languages");
  for (const button of group.group) {
    button.onclick = () =>
      button.setAttribute(
        "aria-checked",
        String(button.getAttribute("aria-checked") !== "true"),
      );
  }
  await reader.apply(group, [group.public.options[0].value]);
  assert.equal(read("Programming languages").public.completion, "filled");
  assert.equal(
    form.querySelector("#Python").getAttribute("aria-checked"),
    "true",
  );
  assert.equal(
    form.querySelector("#Java").getAttribute("aria-checked"),
    "false",
  );
});

test("Citadel applies dates at day precision and uses the saved GPA scale", async (t) => {
  const p = await adapterPage(t, {
    site: "citadel",
    url: posting,
    html: `<article data-career-details-header>${application(`
      <div>
        <label>School <input name="education.0.school" value="Example University"></label>
        <div data-form-field>
          <label data-form-field-label for="gpa">GPA*</label>
          <input id="gpa" name="education.0.gpaValue">
        </div>
        <div data-form-field>
          <label for="gpaScale-0" data-form-field-label>GPA Scale*</label>
          <div data-dropdown-mode-wrapper>
            <button id="gpaScale-0" type="button" role="combobox" data-dropdown-trigger>
              <span data-dropdown-value>Select an option</span>
            </button>
            <select aria-hidden="true" tabindex="-1"><option value=""></option><option value="100">0-100</option></select>
          </div>
        </div>
        <label>Start Date* <input type="date" name="education.0.from"></label>
        <label>Graduation Date* <input type="date" name="education.0.to"></label>
      </div>
    `)}</article>`,
  });
  const backing = p.doc.querySelector("select");
  backing.onchange = () => {
    p.doc.querySelector("[data-dropdown-value]").textContent =
      backing.selectedOptions[0].label;
  };
  await p.fill((w, current) =>
    w.citadelFillApplication(
      {
        ...profile,
        educationData: [
          {
            ...profile.educationData[0],
            gpa: "93/100",
            graduationDate: "2025-05-17",
          },
        ],
      },
      current,
    ),
  );
  assert.equal(p.value('input[name="firstName"]'), "Example");
  assert.equal(p.value('input[name="education.0.gpaValue"]'), "93");
  assert.equal(backing.value, "100");
  assert.equal(p.value('input[name="education.0.from"]'), "");
  assert.equal(p.value('input[name="education.0.to"]'), "2025-05-17");
});
