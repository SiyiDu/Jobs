import { formSource } from "./helpers/fixture.mjs";
import { confirmedAnswer } from "./helpers/verified-answer.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const readerCode = await formSource(["icims-controls", "email-verification"]);
async function fixture(mode) {
  const dom = new JSDOM(
    `<form><div>
    <label for="preference">Preferred schedule*</label>
    <select id="preference" icimsdropdown-enabled="1" required style="display:none"><option value="-1">Select</option><option value="day">Daytime</option><option value="night">Nighttime</option></select>
    <a role="combobox" id="preference_icimsDropdown" aria-label="Preferred schedule*" aria-required="true" aria-expanded="false"></a>
    <div class="dropdown-container" id="preference_icimsDropdown_ctnr"><input aria-label="Search schedules"><ul></ul></div>
  </div></form><button id="next">Next</button>`,
    {
      url: "https://fixture.icims.com/jobs/1/candidate",
      runScripts: "outside-only",
    },
  );
  const w = dom.window,
    doc = w.document,
    root = doc.querySelector("form"),
    trigger = doc.querySelector("a"),
    backing = doc.querySelector("select"),
    search = doc.querySelector("input");
  const listeners = [],
    events = [],
    clicks = [],
    profile = { profileName: "Fixture" };
  let aiCalls = 0,
    navigations = 0;
  w.JobsControlConfig = { enabled: mode === "remote", observe: true };
  w.JobsDiagnostics = {
    note: (...args) => events.push(args),
    useReader() {},
    recentEvents: () => [],
  };
  w.chrome = {
    runtime: {
      id: "test",
      getManifest: () => ({ version: "fixture" }),
      onMessage: { addListener: (listener) => listeners.push(listener) },
      sendMessage: async (message) => {
        if (message.type === "jobs:operator-set")
          return {
            state: { mode: message.mode, epoch: "fixture-agent", since: 1 },
          };
        if (message.type === "jobs:tab-profile")
          return { data: { id: "fixture", profile } };
        if (message.type === "jobs:auto-answers") {
          aiCalls++;
          assert.equal(
            message.fields.length,
            1,
            "Search box/backing select must not become duplicate AI questions",
          );
          assert.equal(message.fields[0].type, "combobox");
          const option = message.fields[0].options.find(
            (option) => option.label === "Daytime",
          );
          assert(option);
          return {
            data: {
              answers: [
                confirmedAnswer(message.fields[0], {
                  fieldId: message.fields[0].fieldId,
                  state: "answer",
                  value: option.value,
                  source: "profile",
                  needsConfirmation: false,
                }),
              ],
            },
          };
        }
        return {};
      },
    },
  };
  trigger.onclick = () =>
    trigger.setAttribute(
      "aria-expanded",
      String(trigger.getAttribute("aria-expanded") !== "true"),
    );
  for (const [index, label] of ["Daytime", "Nighttime"].entries()) {
    const li = doc.createElement("li");
    li.id = "result-selectable_preference_" + index;
    li.setAttribute("role", "option");
    li.setAttribute("dropdown-index", String(index));
    li.title = label;
    li.textContent = label;
    li.onclick = () => {
      clicks.push(label);
      backing.value = index ? "night" : "day";
      trigger.textContent = label;
      trigger.setAttribute("aria-expanded", "false");
      search.value = "";
      backing.dispatchEvent(new w.Event("change", { bubbles: true }));
    };
    doc.querySelector("ul").append(li);
  }
  doc.querySelector("button").onclick = () => navigations++;
  w.eval(readerCode);
  const reader = w.JobsControlFields.create(doc, () => root, { write: true });
  const inspect = () => {
    let result;
    for (const listener of listeners)
      listener(
        { type: "jobs:control-inspect" },
        { id: "test" },
        (value) => (result = value),
      );
    return result.data;
  };
  const dispatch = (message) =>
    new Promise((resolve) => {
      for (const listener of listeners)
        if (listener(message, { id: "test" }, resolve) === true) return;
    });
  return {
    w,
    doc,
    root,
    reader,
    profile,
    trigger,
    backing,
    search,
    clicks,
    events,
    inspect,
    dispatch,
    aiCalls: () => aiCalls,
    navigations: () => navigations,
    close: () => w.close(),
  };
}

test("iCIMS search text is not completion, optional blanks do not block, and populated controls cannot be refilled implicitly", async () => {
  const h = await fixture("reader");
  try {
    h.search.value = "Daytime";
    assert.equal(h.reader.scan()[0].public.filled, false);
    assert.equal(h.reader.state().ready, false);
    h.backing.required = false;
    h.trigger.setAttribute("aria-required", "false");
    h.trigger.setAttribute("aria-label", "Preferred schedule");
    h.doc.querySelector("label").textContent = "Preferred schedule";
    assert.equal(h.reader.scan()[0].public.completion, "optional-empty");
    assert.equal(h.reader.state().ready, true);
    h.backing.value = "night";
    h.trigger.textContent = "Nighttime";
    h.search.value = "";
    assert.equal(h.reader.scan()[0].raw, "Nighttime");
    await assert.rejects(
      h.reader.apply(h.reader.scan()[0], "Daytime"),
      /no longer an editable empty control/,
    );
    assert.equal(h.clicks.length, 0);
  } finally {
    h.close();
  }
});

function fieldPage(html, url) {
  const w = new JSDOM(
    '<form aria-labelledby="job-application-form">' + html + "</form>",
    { url, runScripts: "outside-only" },
  ).window;
  w.eval(readerCode);
  const doc = w.document;
  return {
    w,
    doc,
    reader: () =>
      w.JobsControlFields.create(doc, () => doc.querySelector("form"), {
        write: true,
      }),
    close: () => w.close(),
  };
}
test("a segmented email code stays out of application fields and blocks automatic continuation", async (t) => {
  const h = fieldPage(
    `<label for="name">Name</label><input id="name" value="Fixture" required>
    <fieldset id="email-verification"><legend>Enter the verification code</legend>
    <label for="security-input-0">Security code</label>
    ${Array.from({ length: 8 }, (_, index) => `<input type="text" id="security-input-${index}" maxlength="1" aria-required="true">`).join("")}
    </fieldset><button type="submit">Submit application</button>`,
    "https://job-boards.greenhouse.io/fixture/jobs/123",
  );
  t.after(() => h.close());
  h.doc.querySelector("form").id = "application-form";
  const reader = h.reader();
  const challenge = h.w.readEmailVerification(h.doc);
  assert.equal(challenge.length, 8);
  assert.deepEqual(
    Array.from(reader.scan(), (row) => row.node.id),
    ["name"],
  );
  assert.equal(reader.unrecognized().length, 0);
  assert.equal(reader.state().phase, "email-verification");
  assert.equal(reader.state().ready, false);
  let changes = 0;
  const form = h.doc.querySelector("form");
  form.addEventListener("input", () => changes++);
  const result = await h.w.fillEmailVerification(
    h.doc,
    challenge.id,
    "aB2dE5g8",
    h.w.JobsControlFields.writeText,
    () => true,
  );
  assert.equal(result.ok, true);
  assert.equal(changes, 8);
  assert.equal(
    reader.state().ready,
    false,
    "the user submits the challenge on the website",
  );
  assert.deepEqual(
    Array.from(reader.scan(), (row) => row.node.id),
    ["name"],
  );
  challenge.group.hidden = true;
  assert.equal(reader.state().ready, true);
});

test('JazzHR "No answer" (value 0) is an empty required answer, not a completed one', async () => {
  const h = fieldPage(
    `<label for="resumator-education-value">What's your highest level of education completed? *</label>
    <select id="resumator-education-value" class="form-control"><option value="0">No answer</option><option value="30">Some College</option>
    <option value="50">College - Bachelor of Arts</option><option value="60">College - Bachelor of Science</option></select>`,
    "https://smartlightanalytics.applytojob.com/apply/m8ElvgaNby/Jr-Data-Engineer",
  );
  try {
    const row = h.reader().scan()[0];
    assert.equal(row.public.required, true);
    assert.equal(row.public.filled, false);
    assert(!row.public.options.some((option) => option.label === "No answer"));
    assert.equal(h.reader().state().phase, "complete-required");
    // The adapter's semantic write replaces the placeholder instead of keeping it.
    await h.w.JobsControlFields.chooseSpec(h.doc.querySelector("select"), {
      tiers: [["Some College"]],
    });
    assert.equal(h.doc.querySelector("select").value, "30");
  } finally {
    h.close();
  }
});
