import test from "node:test";
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { adapterPage } from "./helpers/adapter-run.mjs";

// Use the shipped readers in each adapter environment. These are the common
// native and ARIA surfaces, with no page-specific field IDs or answer inference.
// Widget-specific markup and commit protocols are exercised in their own fixtures.
const hosts = {
  adp: "workforcenow.adp.com",
  ashby: "jobs.ashbyhq.com",
  avature: "careers.fixture.test",
  bamboohr: "fixture.bamboohr.com",
  breezy: "fixture.breezy.hr",
  comeet: "www.comeet.com",
  dayforce: "jobs.dayforcehcm.com",
  dover: "jobs.dover.com",
  eightfold: "fixture.eightfold.ai",
  freshteam: "fixture.freshteam.com",
  greenhouse: "job-boards.greenhouse.io",
  gusto: "jobs.gusto.com",
  icims: "careers-fixture.icims.com",
  indeed: "smartapply.indeed.com",
  jazzhr: "fixture.applytojob.com",
  jobvite: "jobs.jobvite.com",
  lever: "jobs.lever.co",
  oracle: "fixture.fa.us2.oraclecloud.com",
  paylocity: "recruiting.paylocity.com",
  phenom: "careers.fixture.test",
  pinpoint: "fixture.pinpointhq.com",
  polymer: "jobs.polymer.co",
  rippling: "ats.rippling.com",
  seek: "www.seek.com.au",
  smartrecruiters: "jobs.smartrecruiters.com",
  successfactors: "career4.successfactors.com",
  tesla: "www.tesla.com",
  tiktok: "careers.tiktok.com",
  ultipro: "recruiting.ultipro.com",
  workable: "apply.workable.com",
  workday: "fixture.wd1.myworkdayjobs.com",
};
test("every form adapter is exercised with renamed controls", async () => {
  const files = await readdir(
    new URL("../source/content/adapters/", import.meta.url),
  );
  assert.deepEqual(
    Object.keys(hosts).sort(),
    files
      .filter((f) => f.endsWith(".js"))
      .map((f) => f.slice(0, -3))
      .sort(),
  );
});
const prompts = ["Preferred workshop", "Pick a field trip"];
function questions(i) {
  const key = i ? "survey_941" : "custom_700",
    title = prompts[i];
  return `<section>
   <label for="${key}">${title}</label>
   <select id="${key}" name="${key}"><option value="">Choose</option><option value="one">Studio</option><option value="two">Trail</option></select>
   <label>${title} notes<textarea name="comments_${key}"></textarea></label>
   <label>${title} reminder<input type="checkbox" name="reminder_${key}"></label>
   <fieldset><legend>${title} session</legend><label><input type="radio" name="slot_${key}" value="1">Morning</label><label><input type="radio" name="slot_${key}" value="2">Evening</label></fieldset>
   <label for="topics_${key}">${title} sessions</label>
   <select multiple id="topics_${key}" name="topics_${key}"><option value="a">Lecture</option><option value="b">Tour</option><option value="c">Dinner</option></select>
   <label for="visit_${key}">${title} date</label><input type="date" id="visit_${key}" name="visit_${key}">
   <label for="reason_${key}">${title} reason</label><input type="text" id="reason_${key}" name="reason_${key}">
   <label for="group_${key}">${title} group</label><input role="combobox" id="group_${key}" aria-expanded="false" aria-controls="options_${key}" aria-autocomplete="both">
   <ul hidden id="options_${key}" role="listbox"><li role="option">General</li></ul>
 </section>`;
}
function attachSearch(box, menu) {
  const actions = [];
  box.onclick = () => {
    actions.push("open");
    menu.hidden = false;
    box.setAttribute("aria-expanded", "true");
  };
  box.oninput = () => {
    actions.push(box.value);
    menu.firstElementChild.textContent = box.value || "General";
  };
  menu.firstElementChild.onclick = () => {
    actions.push("choose");
    box.value = menu.firstElementChild.textContent;
    menu.hidden = true;
    box.setAttribute("aria-expanded", "false");
  };
  return actions;
}
for (const [site, host] of Object.entries(hosts)) {
  test(`${site}: changed prompts and IDs keep native and ARIA controls independent`, async (t) => {
    const markup = questions(0) + questions(1);
    const html =
      site === "avature"
        ? `<form class="tpt_wizard"><div class="WizardFieldInput">${markup}</div></form>`
        : `<form>${markup}</form>`;
    const { doc, w } = await adapterPage(t, {
      site,
      html,
      url: "https://" + host + "/apply",
    });
    const root = doc.querySelector("form"),
      fields = w.JobsControlFields,
      pipe = w.JobsFormPipeline;
    const reader = fields.create(doc, () => root, { write: true });
    const initial = reader.scan();
    assert.equal(
      initial.length,
      16,
      initial.map((r) => r.public.question + " " + r.public.type).join("|"),
    );
    const book = pipe.ledger(root);
    for (const [i, section] of [...doc.querySelectorAll("section")].entries()) {
      const [select, textarea, check, radio, , multi, date, reason, search] =
        section.querySelectorAll("select,textarea,input");
      const actions = attachSearch(search, section.querySelector("ul"));
      const specs = [
        [select, "select-one", i ? "two" : "one", i ? "Trail" : "Studio"],
        [textarea, "textarea", "Note " + i, "Note " + i],
        [check, "checkbox", true, "Yes"],
        [radio, "radio", i ? "Evening" : "Morning", i ? "Evening" : "Morning"],
        [
          multi,
          "select-multiple",
          i ? ["a", "b"] : ["c"],
          i ? "Lecture; Tour" : "Dinner",
        ],
        [date, "date", "2029-01-0" + (i + 1), "2029-01-0" + (i + 1)],
        [reason, "text", "Reason " + i, "Reason " + i],
        [search, "combobox", "Team " + i, "Team " + i],
      ];
      for (const [node, type, value, label] of specs) {
        const row = reader.field(node);
        assert.equal(row.public.type, type);
        assert.ok(
          row.public.question.includes(prompts[i]),
          row.public.question,
        );
        const result = await pipe.write(
          node,
          { value },
          { root, ledger: book, decider: "ai" },
        );
        assert.equal(result.ok, true, type + ": " + result.reason);
        const after = reader.field(node);
        assert.equal(after.public.filled, true);
        assert.equal(after.public.invalid, false);
        assert.equal(reader.response(after)?.response, label);
        assert.equal(book.peek(node).state, "decided");
      }
      assert.deepEqual(actions, ["open", "Team " + i, "choose"]);
    }
    assert.equal(reader.scan().filter((r) => r.public.filled).length, 16);
    assert.equal(root.querySelector("select").value, "one");
    assert.equal(root.querySelector("input[type=radio]").checked, true);
  });
}

test("native catalog and setter agree on disabled groups and duplicate options", async (t) => {
  const html =
    '<form><label for="path">Path</label><select id="path"><option value="">Choose</option><optgroup disabled><option value="x">Unavailable</option></optgroup><option value="a">Studio</option><option disabled value="a">Studio</option></select><label for="types">Types</label><select multiple id="types"><option value="a">Lecture</option><option value="a">Lecture</option><option value="b">Tour</option></select></form>';
  const { doc, w } = await adapterPage(t, {
    site: "breezy",
    html,
    url: "https://fixture.breezy.hr/apply",
  });
  const form = doc.querySelector("form"),
    [one, many] = form.querySelectorAll("select");
  const reader = w.JobsControlFields.create(doc, () => form, { write: true });
  assert.equal(
    reader.field(one).public.options.some((o) => o.value === "x"),
    false,
  );
  await assert.rejects(reader.apply(reader.field(one), "x"));
  assert.equal(one.value, "");
  await reader.apply(reader.field(one), "a");
  assert.equal(one.selectedOptions[0].disabled, false);
  await reader.apply(reader.field(many), ["a", "b"]);
  assert.deepEqual(
    Array.from(many.selectedOptions, (o) => o.value),
    ["a", "b"],
  );
});
test("unavailable radios stay out of the candidate list and retain a preselected answer", async (t) => {
  const html =
    '<form><fieldset><legend>Slot</legend><label><input type="radio" value="a" name="slot">Open</label><label><input type="radio" value="b" name="slot" disabled>Closed</label></fieldset></form>';
  const { doc, w } = await adapterPage(t, {
    site: "gusto",
    html,
    url: "https://jobs.gusto.com/apply",
  });
  const form = doc.querySelector("form"),
    [a, b] = form.querySelectorAll("input");
  const reader = w.JobsControlFields.create(doc, () => form, { write: true });
  assert.deepEqual(
    Array.from(reader.field(a).public.options, (o) => o.label),
    ["Open"],
  );
  b.checked = true;
  const row = reader.field(a);
  assert.equal(reader.response(row)?.response, "Closed");
  await assert.rejects(reader.apply(row, "Open"));
  assert.equal(b.checked, true);
});

// Older pages may keep the same IDs/containers when they switch from
// plain inputs or local menus to linked, searchable comboboxes.
for (const [site, wrapper, marker] of [
  [
    "workday",
    'data-automation-id="formField-companyName"',
    'name="companyName"',
  ],
  ["adp", 'class="input-container"', ""],
  ["greenhouse", "", 'id="auto_complete_input"'],
  ["rippling", 'data-testid="location"', ""],
  ["seek", "", 'data-automation="current-location2"'],
  ["dayforce", "", 'id="jobPostingApplication_42"'],
]) {
  test(`${site}: explicit search and popup linkage override legacy field hints`, async (t) => {
    const { doc, w } = await adapterPage(t, {
      site,
      url: "https://" + hosts[site] + "/apply",
      html: `<form><div ${wrapper}><input ${marker} aria-label="Which team?" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="choices"></div>
        <ul id="choices" role="listbox" hidden><li role="option">General</li></ul></form>`,
    });
    const root = doc.querySelector("form");
    const reader = w.JobsControlFields.create(doc, () => root, { write: true });
    const box = root.querySelector("input"),
      menu = root.querySelector("ul");
    const actions = attachSearch(box, menu);
    const rows = reader.scan();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].public.component, "aria-combobox");
    await reader.apply(rows[0], "Engineering");
    assert.deepEqual(actions, ["open", "Engineering", "choose"]);
    assert.equal(reader.response(reader.field(box)).response, "Engineering");
  });
}
