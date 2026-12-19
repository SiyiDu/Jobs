import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";
import { readTestModule } from "./helpers/module-source.mjs";
import {
  greenhouseHostedRoot,
  greenhouseHostedSubmit,
} from "../src/custom/greenhouse-hosted-form.js";

const routing = await readTestModule("source/content/routing.js");
const url = "https://www.epicgames.com/site/careers/jobs/123?gh_jid=123";
const label = (key, title, required = true) =>
  `<div><label for="${key}"><span>${title}\u2060${required ? "*" : ""}\u2060:</span></label></div>`;
const select = (id) =>
  `<div class="dropdown-autocomplete css-x-container"><div class="css-x-control"><div class="css-x-placeholder">选择</div><input id="${id}" type="text" aria-autocomplete="list"></div></div>`;
const form = `<form>
  <div class="questions">
  ${["First Name", "Last Name", "Email"].map((title) => `<div class="field-group">${label(title, title)}<input type="text" name="questions.${title.toLowerCase().replace(" ", "_")}" placeholder="输入"></div>`).join("")}
  <div class="field-group"><div class="job-form-phone-field">
  <div class="phone-country">${label("phoneCountry", "国家/地区")}${select("phoneCountry")}</div>
  <div class="phone-number">${label("questions.phone", "Phone")}<input type="tel" id="questions.phone" name="questions.phone" disabled></div></div></div>
  ${["resume", "cover_letter"].map((name, i) => `<div class="field-group file resume-or-cover">${label(name, i ? "Cover Letter" : "Resume/CV", !i)}<div class="custom-file-upload"><button type="button">上传文件</button><input name="file.${name}" locale="zh-CN" type="file" style="display:none"></div></div>`).join("")}
  <div class="field-group dropdown">${label("Track", "Select your track")}${select("react-select-3-input")}</div></div>
  <div class="education-form-fields">
  ${[
    ["school_name_id", "学校"],
    ["degree_id", "学位"],
    ["discipline_id", "学科"],
  ]
    .map(
      ([field, title], i) =>
        `<div class="field-group dropdown">${label("educations[0]." + field, title, i < 2)}${select("react-select-" + (i + 4) + "-input")}</div>`,
    )
    .join("")}
  ${["start_date.year", "start_date.month", "end_date.year", "end_date.month"].map((part, i) => `<div class="field-group">${label("educations[0]." + part, ["开始日期（年）", "开始日期（月）", "结束日期（年）", "结束日期（月）"][i], i % 2 === 0)}<input name="educations[0].${part}" type="number"></div>`).join("")}</div>
  <div class="demographic-questions-list"><div class="field-group"><div>${label("Veteran Status", "Veteran Status")}${["Yes", "No"].map((title, i) => `<div class="radio-field"><label><input type="radio" name="demographicQuestions.optionID1" value="answerID${i}"> ${title}</label></div>`).join("")}</div></div></div>
  <span class="ue-onclick-wrap"><button type="button" class="secondary">重置</button></span>
  <span class="ue-onclick-wrap"><button type="button" class="primary">提交</button></span>
</form>`;

test("Epic replaces Apply with a localized form in the same document and only on the matching posting", async (t) => {
  const h = await adapterPage(t, {
    url,
    html: '<span class="ue-onclick-wrap" role="button"><button type="button" class="applyNowButton">申请该职位</button></span>',
  });
  h.w.eval(routing);
  const route = h.w.jobsAdapterRoutes.find((r) => r.id === "greenhouse");
  let claims = 0,
    restarts = 0;
  h.w.chrome.runtime.sendMessage = async () => {
    claims++;
    return { data: { ok: true } };
  };
  h.doc.querySelector("button").onclick = () => {
    h.doc.body.innerHTML = form;
  };
  await h.w.jobsOpenApplication(route.entry, {
    ctx: { isInvalid: false },
    setMessage: (p) => h.phases.push(p),
    restart: () => restarts++,
  });
  assert.equal(claims, 1);
  assert.equal(restarts, 1);
  assert.equal(h.w.jobsEntryPage(route.entry), false);
  assert.equal(h.doc.querySelector(greenhouseHostedSubmit).textContent, "提交");
  assert.equal(h.doc.querySelector(route.selector), null);
  assert.equal(h.w.JobsPlatformConfig.detect(h.doc).id, "greenhouse");
  h.w.history.replaceState({}, "", "?gh_jid=456");
  assert.equal(route.pattern.test(h.doc.URL), false);
  assert.equal(h.w.JobsPlatformConfig.detect(h.doc).id, "generic");
});

function menus(doc) {
  const flag = (name) =>
    `<span class="phone-country-flag"><svg><title>${name}</title></svg></span>${name}<span>+1</span>`;
  const lists = [
    [flag("加拿大"), flag("美国")],
    ["Research", "Engineering"],
    ["Example University"],
    ["Bachelor's Degree"],
    ["Physics"],
  ];
  [...doc.querySelectorAll(".dropdown-autocomplete")].forEach((box, i) => {
    const input = box.querySelector("input");
    const close = () => box.querySelector(".css-test-menu")?.remove();
    input.onkeydown = (e) => {
      if (e.key === "Escape") close();
    };
    input.onmousedown = () => {
      close();
      if (i === 2 && !input.value) return;
      const menu = doc.createElement("div");
      menu.className = "css-test-menu";
      box.append(menu);
      lists[i].forEach((item, n) => {
        const option = doc.createElement("div");
        option.id = `react-select-${i + 2}-option-${n}`;
        option.className = "css-test-option";
        option.innerHTML = item;
        menu.append(option);
        option.onclick = () => {
          const display = box.querySelector(".css-x-placeholder");
          display.className = "css-test-singleValue";
          display.innerHTML = item;
          input.value = "";
          if (i === 0) doc.querySelector("input[type=tel]").disabled = false;
          close();
        };
      });
    };
  });
}

test("Epic reads scoped labels and runs the hosted pipeline through phone, custom selects, education, resume and survey", async (t) => {
  const h = await adapterPage(t, {
    url,
    html: form,
    site: "greenhouse",
    replies: [{ question: "Select your track", response: "Research" }],
  });
  const root = h.doc.querySelector(greenhouseHostedRoot);
  const reader = h.w.JobsControlFields.create(h.doc, () => root);
  const rows = reader.scan();
  assert.deepEqual(
    Array.from(rows, (r) => [r.public.question, r.public.required]),
    [
      ["First Name*", true],
      ["Last Name*", true],
      ["Email*", true],
      ["国家/地区*", true],
      ["Resume/CV*", true],
      ["Cover Letter", false],
      ["Select your track*", true],
      ["学校*", true],
      ["学位*", true],
      ["学科", false],
      ["开始日期（年）*", true],
      ["开始日期（月）", false],
      ["结束日期（年）*", true],
      ["结束日期（月）", false],
      ["Veteran Status*", true],
    ],
  );
  assert.deepEqual(
    Array.from(rows.at(-1).public.options, (o) => o.label),
    ["Yes", "No"],
  );
  assert.equal(rows[7].public.educationIndex, 0);
  assert.equal(rows[6].public.component, "react-select");
  menus(h.doc);
  h.doc.querySelector('[name="questions.last_name"]').value = "Retained";
  const current = {
    ...profile,
    contactData: {
      ...profile.contactData,
      phoneNumber: "+15550100",
      phoneCountryCode: "+1",
    },
    resumeData: { resumeBase64: "Zml4dHVyZQ==", fileName: "fixture.pdf" },
  };
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (m) =>
    m.type === "jobs:tab-profile"
      ? { data: { id: "fixture", profile: current } }
      : send(m);
  h.w.DataTransfer = class {
    files = [];
    items = { add: (file) => this.files.push(file) };
  };
  const resume = root.querySelector('[name="file.resume"]');
  Object.defineProperty(resume, "files", { value: [], writable: true });
  let clicks = 0;
  for (const b of root.querySelectorAll("button")) b.onclick = () => clicks++;
  await h.w.greenhouseRunApplication(
    h.w.JobsAutomatic.observe({
      ctx: { isInvalid: false, onInvalidated() {}, addEventListener() {} },
      pageSession: { phase: "idle" },
      getProfile: async () => current,
      setMessage: (phase) => h.phases.push(phase),
      autofillSettings: {
        saveApplications: false,
        saveResponses: false,
        autoSubmit: false,
      },
    }),
  );
  assert.equal(
    h.value('[name="questions.first_name"]'),
    profile.nameData.firstName,
  );
  assert.equal(h.value('[name="questions.last_name"]'), "Retained");
  assert.equal(h.value('[name="questions.email"]'), profile.contactData.email);
  assert.equal(h.value("input[type=tel]"), "5550100");
  assert.deepEqual(
    [...root.querySelectorAll(".dropdown-autocomplete input")].map((node) =>
      h.w.JobsGreenhouseControls.value(node),
    ),
    [
      "(+1) 美国",
      "Research",
      "Example University",
      "Bachelor's Degree",
      "Physics",
    ],
  );
  assert.deepEqual(
    [...root.querySelectorAll("input[type=number]")].map((n) =>
      Number(n.value),
    ),
    [2021, 9, 2025, 5],
  );
  assert.equal(resume.files[0].name, "fixture.pdf");
  assert.equal(
    root.querySelector('[name="file.cover_letter"]').files.length,
    0,
  );
  assert.equal(h.value("input[type=radio]:checked"), "answerID1");
  assert.equal(clicks, 0);
  assert.equal(h.phases.at(-1), "ready-submit");
});
