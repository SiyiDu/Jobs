import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { formSource } from "./helpers/fixture.mjs";

import { adapterPage, profile } from "./helpers/adapter-run.mjs";
const pageSource = await formSource(["source/content/adapters/workable.js"]);

function page(
  t,
  {
    save = true,
    showCard = true,
    replace = false,
    reuse = false,
    delayedNotifications = false,
  } = {},
) {
  const w = new JSDOM(
    '<form data-ui="application-form"><section data-ui="experience"><button type="button" data-ui="add-section">Add</button></section></form>',
    {
      url: "https://apply.workable.com/fixture/j/SYNTHETIC/apply",
      runScripts: "outside-only",
    },
  ).window;
  t.after(() => w.close());
  w.eval(pageSource);
  const notes = [];
  w.JobsDiagnostics = {
    note: (type, node, detail) => notes.push({ type, node, detail }),
    trace() {},
  };
  const until = w.JobsDOMWait.until;
  w.JobsDOMWait.until = (read, options) =>
    until(read, { ...options, timeout: 80 });
  if (delayedNotifications)
    w.JobsDOMWait.task = () =>
      new Promise((resolve) => w.setTimeout(resolve, 20));

  const root = w.document.querySelector("form"),
    section = root.firstElementChild;
  let adds = 0,
    saves = 0,
    editor,
    live = true,
    pending = 0,
    dirty = {};
  // The site's debounced notifications publish a captured group snapshot.
  // A later editor can therefore restore an earlier entry's dirty marker.
  function notify(id, value) {
    if (!delayedNotifications) return;
    const snapshot = { ...dirty, [id]: value };
    pending++;
    w.setTimeout(() => {
      dirty = snapshot;
      pending--;
    }, 25);
  }
  const values = [],
    titles = [];
  section.querySelector("button").onclick = () => {
    adds++;
    const id = adds;
    // Deliberately synthetic container: no runtime selector may depend on it.
    if (!reuse || !editor) {
      editor = w.document.createElement("div");
      editor.innerHTML =
        '<label>Title<input id="title" required></label><label>Company<input id="company"></label>';
    }
    if (delayedNotifications) editor.oninput = () => notify(id, true);
    editor.querySelectorAll("input").forEach((node) => {
      node.value = "";
    });
    section.append(editor);
    const title = editor.querySelector("#title");
    titles.push(title);
    if (replace)
      title.addEventListener(
        "input",
        () => {
          const fresh = title.cloneNode();
          fresh.value = title.value;
          title.replaceWith(fresh);
        },
        { once: true },
      );
    const button = w.document.createElement("button");
    button.type = "button";
    button.dataset.ui = "save-section";
    editor.append(button);
    button.onclick = () => {
      saves++;
      notify(id, false);
      values.push([
        editor.querySelector("#title").value,
        editor.querySelector("#company").value,
      ]);
      if (save) {
        if (showCard) {
          const card = w.document.createElement("article");
          card.textContent = values.at(-1).join(" · ");
          section.append(card);
        }
        editor.remove();
        button.remove();
      }
    };
  };
  const book = w.JobsFormPipeline.ledger(root);
  const run = (
    entries = [
      { jobTitle: "First role", company: "Company One" },
      { jobTitle: "Second role", company: "Company Two" },
    ],
  ) =>
    w.JobsFormPipeline.within(
      { root, ledger: book, canProceed: () => live },
      () =>
        w.workableFillApplication(
          {
            addressData: {},
            nameData: {},
            contactData: {},
            educationData: [],
            jobData: entries,
          },
          () => live,
        ),
    );
  return {
    w,
    root,
    section,
    book,
    run,
    notes,
    values,
    titles,
    adds: () => adds,
    saves: () => saves,
    pending: () => pending,
    unsaved: () => Object.values(dirty).some(Boolean),
    cancel: () => {
      live = false;
    },
  };
}

test("Workable replacement keeps two experiences independent", async (t) => {
  const h = page(t, { replace: true });
  await h.run();
  assert.deepEqual(h.values, [
    ["First role", "Company One"],
    ["Second role", "Company Two"],
  ]);
  assert.equal(
    h.notes.filter((n) => n.type === "auto_duplicate_decider").length,
    0,
  );
  assert.equal(await h.run(), undefined);
  assert.equal(h.adds(), 2, "rerunning preserves both cards");
});

test("Workable stops when Save closes the editor without a matching summary", async (t) => {
  const h = page(t, { showCard: false });
  assert.equal((await h.run()).manualReview, true);
  assert.equal(h.saves(), 1);
});

test("Workable rechecks both months before Save after the site accepts the second date", async (t) => {
  for (const reset of [true, false]) {
    const h = await adapterPage(t, {
      site: "workable",
      url: "https://apply.workable.com/fixture/j/123456/apply/",
      html: `<form data-ui="application-form">
        <label>First name<input id="firstname" required></label>
        <section data-ui="experience"><button type="button" data-ui="add-section">Add</button></section>
        <button type="button" data-ui="apply-button">Submit</button></form>`,
    });
    const section = h.doc.querySelector("section"),
      actions = [];
    section.querySelector("button").onclick = () => {
      section.insertAdjacentHTML(
        "beforeend",
        `<div>
        <label>Start date<input name="start_date" placeholder="MM/YYYY"></label>
        <label>End date<input name="end_date" placeholder="MM/YYYY"></label>
        <button type="button" data-ui="save-section">Save</button></div>`,
      );
      const [from, to] = section.querySelectorAll("input");
      to.onblur = () => {
        if (reset) from.value = "";
      };
      section.querySelector("[data-ui=save-section]").onclick = () => {
        actions.push([from.value, to.value]);
        section.querySelector("div").remove();
      };
    };
    h.doc.querySelector("[data-ui=apply-button]").onclick = () =>
      actions.push("submit");
    const current = {
      ...profile,
      educationData: [],
      jobData: [{ startDate: "2025-06", endDate: "2025-09" }],
    };
    await h.fill((w, go) => w.workableFillApplication(current, go), {
      current,
      action: "submit",
      selector: "[data-ui=apply-button]",
    });
    assert.deepEqual(
      actions,
      reset ? [] : [["06/2025", "09/2025"], "submit"],
      h.phases.join(","),
    );
    if (reset) assert.ok(h.phases.includes("complete-manually"));
  }
});

test("Workable Save that leaves its editor open holds, without minting another identity", async (t) => {
  const h = page(t, { save: false });
  const result = await h.run();
  assert.match(result.hold, /not saved/);
  assert.equal(h.adds(), 1);
  assert.equal(h.saves(), 1);
  const title = h.section.querySelector("#title"),
    record = h.book.peek(title);
  const repeated = await h.run([
    { jobTitle: "Unrequested replacement", company: "Wrong company" },
  ]);
  assert.match(repeated.hold, /still being edited/);
  assert.equal(h.book.peek(title), record);
  assert.equal(title.value, "First role");
  assert.equal(h.adds(), 1);
  assert.equal(h.saves(), 1);
});

test("Workable fills Date available from the Profile as a complete masked date", async (t) => {
  const h = await adapterPage(t, {
    site: "workable",
    url: "https://apply.workable.com/fixture/j/123456/apply/",
    html: `<form data-ui="application-form">
      <label id="date-label" for="available">Date available</label>
      <div class="react-datepicker__input-container">
        <input type="text" id="available" aria-labelledby="date-label" inputmode="tel" placeholder="MM/DD/YYYY" required>
      </div>
    </form>`,
  });
  const date = h.doc.querySelector("#available");
  date.addEventListener("blur", () => {
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(date.value)) date.value = "";
  });
  await h.fill(() => undefined, {
    current: {
      ...profile,
      applicationData: { earliestStartDate: "2030-06-10" },
    },
  });
  assert.equal(date.value, "06/10/2030");
  assert.equal(h.requests.length, 0, "the bound Profile supplies the date");
});

test("Workable distinguishes a single salary amount from a salary range", async (t) => {
  const h = await adapterPage(t, {
    site: "workable",
    url: "https://apply.workable.com/fixture/j/123456/apply/",
    html: `<form data-ui="application-form">
      <label for="CA_1">What is your desired salary?</label>
      <div data-role="illustrated-input">
        <input id="CA_1" data-ui="CA_1" type="text" texts="[object Object]" required>
      </div>
      <label for="CA_2">Describe your salary expectations</label>
      <div data-role="illustrated-input"><input id="CA_2" data-ui="CA_2" type="text"></div>
    </form>`,
    ai: () => ({ state: "answer", value: "150000", needsConfirmation: false }),
  });
  const root = h.doc.querySelector("form");
  const reader = h.w.JobsControlFields.create(h.doc, () => root, {
    write: true,
  });
  const [amount, description] = reader.scan();
  assert.equal(amount.public.type, "number");
  assert.equal(description.public.type, "text");

  await h.fill(() => undefined, {
    current: {
      ...profile,
      applicationData: {
        salaryPreference: "custom",
        salaryCurrency: "USD",
        salaryBaseRange: "140000-160000",
        salaryTotalRange: "180000-200000",
      },
    },
  });
  assert.equal(h.requests[0].fields[0].type, "number");
  assert.equal(amount.node.value, "", "AI cannot choose the pay basis");
  await assert.rejects(
    reader.apply(amount, "$140,000–$160,000 annually"),
    /single number/,
  );
  assert.equal(amount.node.value, "");
  await reader.apply(amount, "150000");
  assert.equal(amount.node.value, "150,000");
  assert.equal(reader.response(reader.scan()[0])?.response, "150000");
});

test("Workable existing editor is preserved and identical fields outside the entry are untouched", async (t) => {
  const h = page(t);
  h.root.insertAdjacentHTML(
    "afterbegin",
    '<label>Title<input id="external-title" value="Outside value"></label>',
  );
  await h.run();
  assert.deepEqual(h.values, [
    ["First role", "Company One"],
    ["Second role", "Company Two"],
  ]);
  assert.equal(h.root.querySelector("#external-title").value, "Outside value");
  h.section.querySelector("button").click();
  h.section.querySelector("#title").value = "Existing editor";
  const result = await h.run();
  assert.match(result.hold, /still being edited/);
  assert.equal(h.section.querySelector("#title").value, "Existing editor");
  assert.equal(h.adds(), 3);
});

test("Workable confirms the attachment when the displayed resume filename is split", async (t) => {
  const profileResume = "Candidate_Resume.pdf";
  const attachment = (name) => `
    <section><div><span>${name.slice(0, -4)}</span>.pdf</div>
      <div role="menu"><div role="group">
        <a href="/attachment" aria-label="view ${name}"></a>
        <button type="button" aria-label="delete ${name}"></button>
      </div></div>
    </section>`;
  for (const existing of [profileResume, "Other_Resume.pdf", "saving", null]) {
    const h = await adapterPage(t, {
      site: "workable",
      url: "https://apply.workable.com/fixture/j/123456/apply/",
      waitCap: 80,
      html: `<form data-ui="application-form">
        <label>First name<input id="firstname" required></label>
        <div>${attachment(profileResume)}<input type="file" data-ui="cover-letter"></div>
        <div>${existing === "saving" ? "<progress></progress>" : existing ? attachment(existing) : ""}<input type="file" data-ui="resume"></div>
      </form>`,
    });
    const current = {
      ...profile,
      resumeData: { resumeBase64: "JVBERg==", fileName: profileResume },
    };
    const picker = h.doc.querySelector('input[data-ui="resume"]');
    Object.defineProperty(picker, "files", { value: [], writable: true });
    h.w.DataTransfer = class {
      files = [];
      items = { add: (file) => this.files.push(file) };
    };
    let uploads = 0;
    picker.addEventListener("change", () => {
      uploads++;
      if (existing) return;
      h.w.queueMicrotask(() => {
        picker.insertAdjacentHTML("beforebegin", attachment(profileResume));
        picker.files = [];
      });
    });
    let result;
    await h.fill(
      async (w, go) => {
        const fill = w.workableFillApplication(current, go);
        if (existing === "saving") {
          // The site cleared the picker before a previous save finished.
          assert.ok(
            await w.JobsDOMWait.until(
              () =>
                h.notes.some(
                  (note) =>
                    note.type === "auto_section_started" &&
                    note.detail === "resume",
                ),
              { interval: 5, timeout: 500 },
            ),
          );
          h.doc.querySelector("progress").outerHTML = attachment(profileResume);
        }
        result = await fill;
        return result;
      },
      { current },
    );
    assert.ok(!h.phases.includes("plugin-error"));
    assert.equal(uploads, existing ? 0 : 1);
    assert.equal(picker.files.length, 0);
    assert.equal(
      result?.hold,
      existing === "Other_Resume.pdf"
        ? "Review the resume attachment"
        : undefined,
    );
  }
});

test("Workable selects a past start month and omits projected graduation while enrolled", async (t) => {
  const h = await adapterPage(t, {
    site: "workable",
    url: "https://apply.workable.com/fixture/j/123456/apply/",
    html: `<form data-ui="application-form">
      <label>First name<input id="firstname" required></label>
      <section data-ui="education"><button type="button" data-ui="add-section">Add</button></section>
      <button type="button" data-ui="apply-button">Submit</button></form>`,
  });
  const section = h.doc.querySelector("section");
  const actions = [];
  section.querySelector("button").onclick = () => {
    section.insertAdjacentHTML(
      "beforeend",
      `<div data-ui="editor">
      <div><label for="start_date">Start date</label><input id="start_date" name="start_date" inputmode="tel" placeholder="MM/YYYY"></div>
      <label>End date<input name="end_date" inputmode="tel" placeholder="MM/YYYY"></label>
      <button type="button" data-ui="save-section">Save</button></div>`,
    );
    const [start, end] = section.querySelectorAll("input");
    end.onclick = () => actions.push("end");
    start.addEventListener("blur", () => actions.push("blur"));
    start.onclick = () => {
      start.focus();
      start.parentElement.insertAdjacentHTML(
        "beforeend",
        `<div class="react-datepicker">
        <div class="react-datepicker-year-header">2026</div>
        <button type="button" class="react-datepicker__navigation--previous">Previous Year</button>
        <div role="option" class="react-datepicker__month-text react-datepicker__month-7">Aug</div></div>`,
      );
      const picker = section.querySelector(".react-datepicker");
      const year = picker.firstElementChild;
      picker.querySelector("button").onclick = () => {
        year.textContent = String(Number(year.textContent) - 1);
      };
      picker.querySelector("[role=option]").onclick = () => {
        actions.push("select");
        start.value = "08/" + year.textContent;
        picker.remove();
      };
    };
    section.querySelector("[data-ui=save-section]").onclick = () => {
      actions.push([start.value, end.value]);
      section.querySelector("[data-ui=editor]").remove();
    };
  };
  const current = {
    ...profile,
    educationData: [
      { startDate: "2024-08", endDate: "2099-05", currentlyAttending: true },
    ],
    jobData: [],
  };
  await h.fill((w, go) => w.workableFillApplication(current, go), { current });
  assert.deepEqual(actions, ["select", "blur", ["08/2024", ""]]);
});

test("Workable refuses to save when a later company write erased the title", async (t) => {
  const h = page(t);
  h.section.addEventListener("input", (event) => {
    if (event.target.id === "company")
      h.section.querySelector("#title").value = "";
  });
  assert.equal((await h.run()).manualReview, true);
  assert.equal(h.saves(), 0);
  assert.equal(h.adds(), 1);
});

test("the common commit check sees a silent value reset without a DOM mutation", async (t) => {
  const h = await adapterPage(t, {
    site: "workable",
    url: "https://apply.workable.com/fixture/j/123456/apply/",
    html: '<form data-ui="application-form"><section data-ui="experience"><label>Start date<input name="start_date" placeholder="MM/YYYY" value="06/2025"></label></section></form>',
  });
  const input = h.doc.querySelector("input");
  assert.ok(h.w.JobsControlFields.component(input));
  const kept = h.w.JobsFormPipeline.held(h.doc.querySelector("form"), input);
  input.value = "";
  assert.equal(await kept, false);
});

test("an unfamiliar editor with no recognized fields never receives a blank Save", async (t) => {
  const h = page(t);
  let saves = 0;
  h.section.querySelector("button").onclick = () => {
    const save = h.w.document.createElement("button");
    save.type = "button";
    save.dataset.ui = "save-section";
    save.onclick = () => saves++;
    h.section.append(save);
  };
  assert.equal((await h.run()).manualReview, true);
  assert.equal(saves, 0);
});
