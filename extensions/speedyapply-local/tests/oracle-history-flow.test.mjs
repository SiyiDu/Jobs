import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

async function historyPage(t, { dates = false } = {}) {
  const f = await adapterPage(t, {
    site: "oracle",
    url: "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/1/apply/section/1",
    html: '<form><section role="region" aria-label="Experience"><button type="button" class="apply-flow-profile-item-tile__new-tile">Add</button></section></form>',
  });
  const region = f.doc.querySelector("section"),
    saved = [];
  region.querySelector("button").onclick = () => {
    const editor = f.doc.createElement("div");
    editor.innerHTML = [
      ["employerName", "Employer Name"],
      ["jobTitle", "Job Title"],
      ["responsibilities", "Responsibilities"],
    ]
      .map(
        ([name, label]) =>
          `<div class="input-row"><label class="input-row__label" for="${name}">${label}</label>${name === "responsibilities" ? `<textarea id="${name}" name="${name}"></textarea>` : `<input id="${name}" name="${name}">`}</div>`,
      )
      .join("");
    if (dates)
      editor.insertAdjacentHTML(
        "beforeend",
        '<div class="input-row"><label class="input-row__label" for="month-startDate-1">Start Date</label><input class="cx-select-input" role="combobox" name="startDate" id="month-startDate-1" aria-controls="months" aria-expanded="false"></div>',
      );
    const save = f.doc.createElement("button");
    save.type = "button";
    save.className = "save-btn";
    save.onclick = () => {
      const value = (name) => editor.querySelector(`[name="${name}"]`).value;
      saved.push([
        value("employerName"),
        value("jobTitle"),
        value("responsibilities"),
      ]);
      const tile = f.doc.createElement("article");
      tile.className = "apply-flow-profile-item-tile";
      tile.innerHTML =
        '<div class="apply-flow-profile-item-tile__summary"><div class="apply-flow-profile-item-tile__summary-title"></div><div class="apply-flow-profile-item-tile__summary-subtitle"></div></div>';
      tile.querySelector(
        ".apply-flow-profile-item-tile__summary-title",
      ).textContent = value("jobTitle");
      tile.querySelector(
        ".apply-flow-profile-item-tile__summary-subtitle",
      ).textContent = value("employerName");
      editor.remove();
      region.append(tile);
    };
    editor.append(save);
    region.append(editor);
  };
  return { ...f, saved };
}

test("Oracle writes both replacement history editors through the real run ledger", async (t) => {
  const f = await historyPage(t);
  const jobData = [
    { company: "First Co", jobTitle: "Engineer", description: "First work" },
    { company: "Second Co", jobTitle: "Developer", description: "Second work" },
  ];
  let completed;
  await f.fill(
    async (w, canProceed) => {
      completed = await w.oracleFillHistory(
        f.doc.querySelector("form"),
        { jobData },
        canProceed,
      );
    },
    { current: { ...profile, educationData: [], jobData } },
  );
  assert.equal(completed, true);
  assert.deepEqual(
    f.saved,
    jobData.map((entry) => [entry.company, entry.jobTitle, entry.description]),
  );
  assert.equal(
    f.notes.some((note) => note.type === "auto_duplicate_decider"),
    false,
  );
  assert.equal(f.requests.length, 0);
});

test("Oracle keeps an editor open when a supplied optional date cannot be written", async (t) => {
  const f = await historyPage(t, { dates: true });
  const jobData = [
    {
      company: "First Co",
      jobTitle: "Engineer",
      description: "Work",
      startDate: "2025-01",
    },
  ];
  let completed;
  await f.fill(
    async (w, canProceed) => {
      completed = await w.oracleFillHistory(
        f.doc.querySelector("form"),
        { jobData },
        canProceed,
      );
    },
    { current: { ...profile, educationData: [], jobData } },
  );
  assert.equal(completed, false);
  assert.equal(f.saved.length, 0);
  assert(f.doc.querySelector(".save-btn"));
  assert.equal(f.value('[name="employerName"]'), "First Co");
});

test("Oracle expands native skill records, fills distinct entries and preserves saved skills", async (t) => {
  const f = await adapterPage(t, {
    site: "oracle",
    url: "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/1/apply/section/1",
    html: '<form><section role="region" aria-label="Skills Required"><div class="skills-desired"></div><button type="button" class="apply-flow-profile-item-tile__new-tile">Add More Skills</button></section></form>',
  });
  const region = f.doc.querySelector("section"),
    saved = [];
  region.querySelector("button").onclick = () => {
    const editor = f.doc.createElement("div");
    editor.innerHTML =
      '<div class="input-row"><label class="input-row__label input-row__label--required" for="skill">Skill</label><input name="skills" id="skill" required></div><button type="button" class="save-btn">Save</button>';
    editor.querySelector("button").onclick = () => {
      const skill = editor.querySelector("input").value;
      saved.push(skill);
      const tile = f.doc.createElement("article");
      tile.className = "apply-flow-profile-item-tile";
      tile.innerHTML =
        '<div class="apply-flow-profile-item-tile__summary"><div class="apply-flow-profile-item-tile__summary-title"></div></div>';
      tile.querySelector(
        ".apply-flow-profile-item-tile__summary-title",
      ).textContent = skill;
      editor.remove();
      region.append(tile);
    };
    region.append(editor);
  };
  const current = {
    ...profile,
    educationData: [],
    skillsData: ["Python", "Java"],
  };
  let complete;
  await f.fill(
    async (w, live) => {
      complete = await w.oracleFillHistory(
        f.doc.querySelector("form"),
        current,
        live,
      );
      assert.equal(
        await w.oracleFillHistory(f.doc.querySelector("form"), current, live),
        true,
      );
    },
    { current },
  );
  assert.equal(complete, true);
  assert.deepEqual(saved, ["Python", "Java"]);
  assert.equal(
    f.notes.some((note) => note.type === "auto_duplicate_decider"),
    false,
  );
});
