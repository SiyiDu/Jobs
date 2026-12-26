import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const jobs = [
  { company: "Alpha", jobTitle: "Analyst" },
  { company: "Beta", jobTitle: "Writer" },
];
const data = { ...profile, jobData: jobs, educationData: [], languageData: [] };
const greenhouse = (i, company) =>
  `<div class="employment-form"><input value="${company}" id="company-name-${i}"><input class="role" id="title-${i}"></div>`;
const group = (fn) => fn(0, "Beta") + fn(1, "Alpha");
const forms = [
  [
    "greenhouse",
    "greenhouseFillEmploymentHistory",
    `<div class="employment--container">${group(greenhouse)}</div>`,
  ],
  [
    "greenhouse",
    "greenhouseLegacyFillEmploymentHistory",
    `<div id="employment_section">${group((i, c) => `<div class="employment"><input id="employment_company_name_${i}" value="${c}"><input class="role" id="employment_title_${i}"></div>`)}</div>`,
  ],
  [
    "paylocity",
    "paylocityFillEmploymentHistory",
    group(
      (i, c) =>
        `<div class="work-history-group"><input data-automation-id="workHistoryCompanyName${i}" value="${c}"><input class="role" data-automation-id="workHistoryPosition${i}"></div>`,
    ),
  ],
  [
    "icims",
    "icimsFillEmploymentHistory",
    group(
      (i, c) =>
        `<section><fieldset><legend><span>Work (${i + 1})</span></legend><div><label><span>Employer</span></label></div><div><input value="${c}"></div><div><label><span>Title</span></label></div><div><input class="role"></div></fieldset></section>`,
    ),
  ],
  [
    "freshteam",
    "freshteamFillApplication",
    group(
      (i, c) =>
        `<div class="employer-group"><input value="${c}" name="applicant[lead_attributes][positions_attributes][][company]"><input class="role" name="applicant[lead_attributes][positions_attributes][][title]"></div>`,
    ),
    data,
  ],
  [
    "phenom",
    "phenomFillExperiencePage",
    `<fieldset id="experienceData">${group((i, c) => `<fieldset id="experienceData[${i}]"><input id="companyName${i}" value="${c}"><input class="role" id="title${i}"></fieldset>`)}</fieldset>`,
    data,
  ],
];
for (const [site, fn, html, input = jobs] of forms)
  test(
    fn + " matches prefilled employers independently of order",
    async (t) => {
      const { w, doc } = await adapterPage(t, {
        site,
        html: "<form>" + html + "</form>",
      });
      const root = doc.querySelector("form");
      const result = await w.JobsFormPipeline.within(
        {
          root,
          ledger: w.JobsFormPipeline.ledger(root),
          canProceed: () => true,
        },
        () => w[fn](input),
      );
      assert.deepEqual(
        [...doc.querySelectorAll(".role")].map((n) => n.value),
        ["Writer", "Analyst"],
      );
      assert.equal(result?.hold, undefined);
    },
  );

test("a discarded ambiguous history result still prevents supplementation and final submission", async (t) => {
  const h = await adapterPage(t, {
    site: "greenhouse",
    html: `<form><div class="employment--container">${greenhouse(0, "Alpha")}<button type="button" class="add-another-button">Add</button></div><button type="button" id="finish">Submit</button></form>`,
  });
  let clicks = 0;
  h.doc.addEventListener("click", () => clicks++);
  await h.fill(
    async (w, go) => {
      await w.JobsFormPipeline.section("employment", () =>
        w.greenhouseFillEmploymentHistory(
          [jobs[0], { company: "Alpha", jobTitle: "Manager" }],
          go,
        ),
      );
    },
    { action: "submit", selector: "#finish" },
  );
  assert.equal(clicks, 0);
  assert.equal(h.doc.querySelector(".role").value, "");
  assert.equal(h.requests.length, 0);
  assert.equal(h.phases.at(-1), "complete-manually");
});

test("a profile parser changing the claimed employer stops the rest of the row", async (t) => {
  const h = await adapterPage(t, {
    site: "greenhouse",
    html: `<form><div class="employment--container">${greenhouse(0, "")}</div></form>`,
  });
  const company = h.doc.querySelector("#company-name-0");
  company.onblur = () => {
    company.value = "Another company";
  };
  const result = await h.w.greenhouseFillEmploymentHistory([jobs[0]]);
  assert.equal(company.value, "Another company");
  assert.equal(h.doc.querySelector(".role").value, "");
  assert.ok(result?.manualReview);
});

test("SEEK only adds missing cards and reuses the drawer without sharing decisions", async (t) => {
  const { w, doc } = await adapterPage(t, {
    site: "seek",
    html: `<form><div data-automation="career-history-section"><div data-automation="read-role">Writer · Beta</div><button type="button" data-automation="add-role">Add</button></div></form>`,
  });
  const root = doc.querySelector("form"),
    list = root.firstElementChild;
  const drawer = doc.createElement("div");
  drawer.dataset.automation = "career-history-form-drawer";
  drawer.innerHTML =
    '<input data-automation="role-title"><input data-automation="company-name"><button type="button" data-automation="career-history-save-button">Save</button>';
  const saved = [];
  list.querySelector("button").onclick = () => {
    drawer.querySelectorAll("input").forEach((node) => (node.value = ""));
    root.append(drawer);
  };
  drawer.querySelector("button").onclick = () => {
    const text = [...drawer.querySelectorAll("input")]
      .map((n) => n.value)
      .join(" · ");
    saved.push(text);
    drawer.remove();
    const row = doc.createElement("div");
    row.dataset.automation = "read-role";
    row.textContent = text;
    list.append(row);
  };
  const ledger = w.JobsFormPipeline.ledger(root);
  const run = () =>
    w.JobsFormPipeline.within({ root, ledger, canProceed: () => true }, () =>
      w.seekFillEmploymentHistory([
        ...jobs,
        { company: "Gamma", jobTitle: "Engineer" },
      ]),
    );
  assert.equal(await run(), undefined);
  assert.equal(await run(), undefined);
  assert.deepEqual(saved, ["Analyst · Alpha", "Engineer · Gamma"]);
});

test("UltiPro adds the missing record after a prefilled one and checks the saved summary", async (t) => {
  const { w, doc } = await adapterPage(t, {
    site: "ultipro",
    html: `<form><div><div><h2>Work Experience</h2><span></span><span></span><span><button type="button" aria-label="Add Experience">Add</button></span></div></div><div><ul class="listtype"><li>Analyst · Alpha</li></ul></div></form>`,
  });
  let adds = 0;
  const list = doc.querySelector("ul");
  doc.querySelector("button").onclick = () => {
    adds++;
    const row = doc.createElement("li");
    row.innerHTML =
      '<div class="dialogBox in"><input data-automation="company-textbox"><input data-automation="job-title-textbox"><button type="button" data-automation="save-button">Save</button></div>';
    list.prepend(row);
    row.querySelector("button").onclick = () => {
      row.textContent = [...row.querySelectorAll("input")]
        .map((n) => n.value)
        .join(" · ");
    };
  };
  const run = () =>
    w.ultiproAddEntries(
      ["Work Experience", "工作经验"],
      ["Add Experience", "添加工作经验"],
      jobs,
      (entry, item) => [
        {
          name: "company",
          find: item + "//input[@data-automation='company-textbox']",
          answer: entry.company,
        },
        {
          name: "title",
          find: item + "//input[@data-automation='job-title-textbox']",
          answer: entry.jobTitle,
        },
      ],
    );
  assert.equal(await run(), undefined);
  assert.equal(await run(), undefined);
  assert.equal(adds, 1);
  assert.equal(list.firstElementChild.textContent, "Beta · Writer");
});

test("losing a newly filled employer during the title write holds the row", async (t) => {
  const h = await adapterPage(t, {
    site: "greenhouse",
    html: `<form><div class="employment--container">${greenhouse(0, "")}</div></form>`,
  });
  const company = h.doc.querySelector("#company-name-0");
  h.doc.querySelector(".role").onblur = () => {
    company.value = "";
  };
  const result = await h.w.greenhouseFillEmploymentHistory([jobs[0]]);
  assert.equal(h.doc.querySelector(".role").value, "Analyst");
  assert.equal(company.value, "");
  assert.ok(result?.manualReview);
});

const websites = {
  linkedin: "https://network.example.test/me",
  github: "https://code.example.test/me",
  websites: ["https://code.example.test/me ", "https://example.test/site"],
};
for (const [site, row, button, run] of [
  [
    "freshteam",
    '<input name="applicant[lead_attributes][profile_links][][url]">',
    "<button type=button class=add>Add</button>",
    (w) => w.freshteamFillWebsites(websites),
  ],
  [
    "tesla",
    '<div class="ProfileLink_row"><input></div>',
    '<div class="ProfileLink"><button type=button><span class="Add">Add</span></button></div>',
    (w) =>
      w.teslaFillPersonalInformation({ ...profile, websiteData: websites }),
  ],
  [
    "phenom",
    '<fieldset id="websites[0]"><input id="website-url"></fieldset>',
    '<button type=button id="add-websites">Add</button>',
    (w) => w.phenomFillPreferencesPage({ ...profile, websiteData: websites }),
  ],
])
  test(
    site + " matches draft URLs by value and adds only missing unique links",
    async (t) => {
      const { w, doc } = await adapterPage(t, {
        site,
        html:
          '<form><fieldset class="link-group" id="websites">' +
          row +
          row +
          button +
          "</fieldset></form>",
      });
      const root = doc.querySelector("form");
      const inputs = () => [...root.querySelectorAll("input")];
      const existing = inputs()[0];
      existing.value = websites.github;
      let added = 0;
      root.querySelector("button").onclick = () => {
        added++;
        root.querySelector("fieldset").insertAdjacentHTML("beforeend", row);
      };
      for (let i = 0; i < 2; i++) {
        await w.JobsFormPipeline.within(
          {
            root,
            ledger: w.JobsFormPipeline.ledger(root),
            canProceed: () => true,
          },
          () => run(w),
        );
        assert.deepEqual(
          inputs().map((node) => node.value),
          [websites.github, websites.linkedin, websites.websites[1]],
        );
        assert.equal(added, 1);
      }
    },
  );

test("UltiPro rechecks the editor before saving prepended links", async (t) => {
  const row =
    '<div><input data-automation="title-textbox"><input data-automation="url-textbox"></div>';
  for (const interrupt of [true, false]) {
    const { w, doc } = await adapterPage(t, {
      site: "ultipro",
      html:
        '<form><section><div><h2>Links</h2><span></span><span></span><span><button type=button aria-label="Edit Links"></button><button type=button aria-label="Add Link"></button></span></div></section><div id="editor">' +
        row +
        '<button type=button data-automation="save-button"></button></div></form>',
    });
    let live = true,
      saved = 0;
    const editor = doc.querySelector("#editor");
    doc.querySelector('[aria-label="Add Link"]').onclick = () => {
      editor.insertAdjacentHTML("afterbegin", row);
      if (interrupt) live = false;
    };
    editor.querySelector("button").onclick = () => saved++;
    await w.ultiproFillWebsites(
      { linkedin: websites.linkedin, github: websites.github },
      () => live,
    );
    assert.equal(saved, interrupt ? 0 : 1);
    assert.deepEqual(
      [...editor.querySelectorAll("input")].map((n) => n.value),
      [
        ...(interrupt ? ["", ""] : ["GitHub", websites.github]),
        "LinkedIn",
        websites.linkedin,
      ],
    );
  }
});
