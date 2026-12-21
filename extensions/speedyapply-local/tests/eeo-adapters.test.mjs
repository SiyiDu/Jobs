import { formSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { menuFixture } from "./helpers/menu-fixtures.mjs";

const source = await formSource(
  [
    "menu-controls",
    "icims-controls",
    "source/content/adapters/adp.js",
    "source/content/adapters/jobvite.js",
    "source/content/adapters/ultipro.js",
    "source/content/adapters/icims.js",
  ],
  {
    doubles: {
      "source/content/shared/dom-controls.js": [
        "jobsFindXPath",
        "jobsFindAllXPath",
        "jobsWaitForCssNodes",
        "jobsWaitForXPathNodesWithRetry",
      ],
      "source/content/shared/profile-format.js": [
        "jobsFormatToday",
        "jobsFormatFullName",
      ],
    },
  },
);
const employment = {
  gender: "Female",
  ethnicity: "Asian",
  hispanicOrLatino: false,
  disability: false,
};
function harness(html, url = "https://fixture.invalid/apply") {
  const dom = new JSDOM("<form>" + html + "</form>", {
      url,
      runScripts: "outside-only",
    }),
    w = dom.window;
  w.eval(source);
  w.jobsFindXPath = (path) =>
    w.document.evaluate(
      path,
      w.document,
      null,
      w.XPathResult.FIRST_ORDERED_NODE_TYPE,
      null,
    ).singleNodeValue;
  w.jobsFindAllXPath = (path) => {
    const found = w.document.evaluate(
      path,
      w.document,
      null,
      w.XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
      null,
    );
    return Array.from({ length: found.snapshotLength }, (_, i) =>
      found.snapshotItem(i),
    );
  };
  Object.assign(w, {
    jobsWaitForCssNodes: async () => [],
    jobsFormatFullName: () => "",
  });
  return { w, doc: w.document, close: () => w.close() };
}
const select = (attrs, labels) =>
  `<select ${attrs}><option value="">Select...</option>${labels.map((label, i) => `<option value="v${i}">${label}</option>`).join("")}</select>`;

test("iCIMS EEO opt-out commits both visible and hidden values", async () => {
  const gender = "I choose not to disclose",
    label = "Opt Out",
    code = "o";
  const h = harness(
    '<div><label for="CandProfileFields.Gender">Gender*</label><select id="CandProfileFields.Gender" icimsdropdown-enabled="1" style="display:none"><option value="-1">Select</option><option value="m">Male</option><option value="f">Female</option><option value="o">Opt Out</option></select><a role="combobox" id="CandProfileFields.Gender_icimsDropdown" aria-label="Gender" aria-expanded="false"><span class="dropdown-text">Select</span></a><div class="dropdown-container"><input><ul></ul></div></div>',
    "https://fixture.icims.com/jobs/1/candidate",
  );
  const w = h.w,
    trigger = h.doc.querySelector("a"),
    search = h.doc.querySelector("input"),
    backing = h.doc.querySelector("select"),
    list = h.doc.querySelector("ul");
  w.jobsWaitForXPathNodesWithRetry = async () => [];
  trigger.onclick = () =>
    trigger.setAttribute(
      "aria-expanded",
      String(trigger.getAttribute("aria-expanded") !== "true"),
    );
  search.oninput = () => {
    if (search.value !== label) return;
    const li = h.doc.createElement("li");
    li.setAttribute("role", "option");
    li.setAttribute("dropdown-index", "1");
    li.textContent = label;
    li.title = label;
    li.onclick = () => {
      backing.value = code;
      trigger.querySelector("span").textContent = label;
      trigger.setAttribute("aria-expanded", "false");
      search.value = "";
    };
    list.replaceChildren(li);
  };
  try {
    await w.icimsFillDisclosures({ ...employment, gender });
    assert.equal(backing.value, code);
    assert.equal(w.JobsIcimsControls.value(trigger), label);
    backing.value = "-1";
    trigger.querySelector("span").textContent = "Select";
    list.replaceChildren();
    // The shared entrance passes the rule's spec; the component reads this list for it.
    const options = await w.JobsIcimsControls.readOptions(trigger, () => true, {
      optionSpec: w.JobsProfileAnswers.eeoSpec(
        "gender",
        { ...employment, gender },
        { knownQuestion: true },
      ),
    });
    assert.deepEqual(
      Array.from(options, (option) => option.label),
      [label],
      "supplement searches the same site wording",
    );
    assert.equal(
      backing.value,
      "-1",
      "reading candidates does not select them",
    );
  } finally {
    h.close();
  }
});

test("ADP paired opt-out respects an existing ethnicity selection", async () => {
  const h = menuFixture("adp", {
    source,
    labels: ["Hispanic or Latino", "Not Hispanic or Latino"],
  });
  h.doc.querySelector("label").textContent = "Ethnicity";
  const trigger = h.doc.getElementById("target"),
    wrapper = h.doc.createElement("div");
  trigger.before(wrapper);
  wrapper.append(trigger);
  h.doc.body.insertAdjacentHTML(
    "beforeend",
    '<div id="enthinicityAndRaceId"><label><input type="checkbox">Prefer not to say</label></div>',
  );
  try {
    await h.w.adpFillDisclosures(employment);
    assert.equal(
      h.doc.getElementById("target-native").selectedOptions[0].text,
      "Not Hispanic or Latino",
    );
    await h.w.adpFillDisclosures({ ethnicity: "I choose not to disclose" });
    assert.equal(
      h.doc.querySelector("#enthinicityAndRaceId input").checked,
      false,
    );
    assert.equal(
      h.doc.getElementById("target-native").selectedOptions[0].text,
      "Not Hispanic or Latino",
    );
  } finally {
    h.close();
  }
});

test("Jobvite numeric radio values are selected from labels, and unrelated questions are untouched", async () => {
  const h = harness(
    '<fieldset><legend>Gender</legend><label><input name="gender" type="radio" value="1">Male</label><label><input name="gender" type="radio" value="2">Female</label></fieldset><fieldset><legend>Race / ethnicity</legend>' +
      select('name="input-race"', [
        "Asian",
        "White",
        "Decline to Self Identify",
      ]) +
      '</fieldset><label><input name="unrelated" type="checkbox">Yes</label>',
  );
  h.w.jobsFormatToday = () => "";
  try {
    await h.w.jobviteFillDisclosures({
      employmentData: employment,
      nameData: {},
    });
    assert.equal(h.doc.querySelector("input:checked").value, "2");
    assert.equal(
      h.doc.querySelector("select").selectedOptions[0].text,
      "Asian",
    );
    assert.equal(h.doc.querySelector('[name="unrelated"]').checked, false);
  } finally {
    h.close();
  }
});

test("UltiPro decline checkbox is a rule decision and never replaces an existing select answer", async () => {
  const h = harness(
    select('data-automation="country-questions-gender"', ["Male", "Female"]) +
      '<label><input type="checkbox" data-automation="gender-decline-checkbox">Prefer not to say</label>',
  );
  try {
    await h.w.ultiproFillDisclosures({ gender: "I choose not to disclose" });
    assert.equal(h.doc.querySelector("input").checked, true);
    h.doc.querySelector("input").checked = false;
    h.doc.querySelector("select").value = "v0";
    await h.w.ultiproFillDisclosures({ gender: "I choose not to disclose" });
    assert.equal(h.doc.querySelector("input").checked, false);
    assert.equal(h.doc.querySelector("select").value, "v0");
  } finally {
    h.close();
  }
});
