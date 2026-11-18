import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const remove =
  '<button type="button" class="formOperate-remove">Remove</button>';
const group = (name, rows) =>
  '<section><div><div><p class="createFormSection-text">' +
  name +
  '</p></div></div><div class="entries"><i class="addMore-plus"></i>' +
  rows +
  "</div></section>";
const row = '<div class="resumeEditForm-item">' + remove + "</div>";

async function application(
  t,
  { draft = "", attachment = false, parse = false, ready = false } = {},
) {
  const p = await adapterPage(t, {
    site: "tiktok",
    url: "https://lifeattiktok.com/resume/123/apply",
    html:
      '<form id="other">' +
      remove +
      '</form><form id="resume"><div data-test="uploadResume"><input type="file"></div>' +
      group("Work Experience", draft) +
      group("Education", "") +
      "</form>",
  });
  const form = p.doc.querySelector("#resume");
  const clicks = [];
  p.doc.addEventListener("click", (e) => {
    if (e.target.matches(".addMore-plus")) {
      const group = e.target.parentElement;
      const n = group.querySelectorAll(".resumeEditForm-item").length;
      group.insertAdjacentHTML(
        "beforeend",
        '<div class="resumeEditForm-item"><input id="company' +
          n +
          '"><input id="title' +
          n +
          '">' +
          remove +
          "</div>",
      );
      return;
    }
    if (!e.target.matches(".formOperate-remove")) return;
    clicks.push(
      e.target.closest("form").id +
        ":" +
        (e.target.closest("section")?.querySelector("p").textContent ||
          "other"),
    );
    e.target.closest(".resumeEditForm-item")?.remove();
  });
  const dates = [];
  const bind = p.w.JobsFormPipeline.bind;
  p.w.JobsFormPipeline = {
    ...p.w.JobsFormPipeline,
    bind(bindings, ...args) {
      for (const b of bindings)
        if (b.name === "start" || b.name === "end")
          dates.push(b.answer || null);
      return bind(bindings, ...args);
    },
  };
  p.w.jobsUploadResume = () => {
    if (parse)
      form
        .querySelectorAll(".entries")
        .forEach((g, i) =>
          g.insertAdjacentHTML(
            "beforeend",
            i === 0
              ? '<div class="resumeEditForm-item"><input id="companyParsed" value="Parsed employer">' +
                  remove +
                  "</div>"
              : row,
          ),
        );
    if (ready)
      form.insertAdjacentHTML(
        "beforeend",
        '<p class="loadedFilename">fixture.pdf</p>',
      );
    return form.querySelector('input[type="file"]');
  };
  const run = (overrides = {}) => {
    const current = {
      ...profile,
      jobData: [],
      educationData: [],
      resumeData: attachment
        ? { fileName: "fixture.pdf", resumeBase64: "AA==" }
        : {},
      ...overrides,
    };
    return p.w.JobsFormPipeline.within(
      { root: form, ledger: p.w.JobsFormPipeline.ledger(form) },
      () => p.w.tiktokFillApplication(current, () => true, form),
    );
  };
  return { form, run, clicks, dates };
}

test("TikTok preserves draft entries on fill and retry without an upload", async (t) => {
  const p = await application(t, { draft: row });
  await p.run();
  await p.run();
  assert.deepEqual(p.clicks, []);
  assert.ok(p.form.querySelector(".resumeEditForm-item"));
});

test("TikTok never clears existing entries when a fresh attachment is parsed into a draft", async (t) => {
  const p = await application(t, {
    draft: row,
    attachment: true,
    parse: true,
    ready: true,
  });
  const original = p.form.querySelector(".resumeEditForm-item");
  await p.run({ jobData: [{ company: "Fixture" }] });
  assert.deepEqual(p.clicks, []);
  assert.ok(original.isConnected);
});

test("TikTok only replaces newly parsed rows with corresponding Profile entries in the active form", async (t) => {
  const p = await application(t, {
    attachment: true,
    parse: true,
    ready: true,
  });
  await p.run({ jobData: [{ company: "Fixture" }] });
  assert.deepEqual(p.clicks, ["resume:Work Experience"]);
  assert.ok(
    p.form
      .querySelectorAll(".entries")[1]
      .querySelector(".resumeEditForm-item"),
  );
});

test("TikTok holds an unacknowledged upload without clearing parsed or draft entries", async (t) => {
  const p = await application(t, { attachment: true, parse: true });
  const result = await p.run({ jobData: [{ company: "Fixture" }] });
  assert.ok(result?.hold);
  assert.deepEqual(p.clicks, []);
});

test("TikTok preserves parsed rows when the site cannot add a replacement", async (t) => {
  const p = await application(t, {
    attachment: true,
    parse: true,
    ready: true,
  });
  p.form.querySelector(".addMore-plus").remove();
  assert.ok((await p.run({ jobData: [{ company: "Fixture" }] }))?.hold);
  assert.deepEqual(p.clicks, []);
  assert.equal(p.form.querySelector("#companyParsed").value, "Parsed employer");
});

test("TikTok only binds supplied work and education dates", async (t) => {
  const dateRow = '<div class="resumeEditForm-item"></div>';
  const p = await application(t, { draft: dateRow });
  p.form
    .querySelectorAll(".entries")[1]
    .insertAdjacentHTML("beforeend", dateRow);
  await p.run({
    jobData: [{ startDate: "2022-03" }],
    educationData: [{ endDate: "2026-05" }],
  });
  assert.deepEqual(p.dates, ["2022-03", null, null, "2026-05"]);
});

test("TikTok does not put a Profile job title into a restored row for a different employer", async (t) => {
  const draft =
    '<div class="resumeEditForm-item"><input id="company0" value="Prior employer"><input id="title0"></div>';
  const p = await application(t, { draft });
  const data = {
    jobData: [{ company: "Other employer", jobTitle: "Another role" }],
  };
  await p.run(data);
  await p.run(data);
  assert.equal(p.form.querySelector("#company0").value, "Prior employer");
  assert.equal(p.form.querySelector("#title0").value, "");
  assert.equal(p.form.querySelector("#company1").value, "Other employer");
  assert.equal(p.form.querySelector("#title1").value, "Another role");
  assert.equal(p.form.querySelectorAll(".resumeEditForm-item").length, 2);
});
