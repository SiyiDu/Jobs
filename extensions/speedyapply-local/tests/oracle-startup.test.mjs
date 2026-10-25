import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const base =
  "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/123/apply/";
const email =
  '<main id="main"><div class="input-row"><label>Email Address<input name="email" type="email" required></label></div></main>';
const application =
  '<div class="input-row"><label>First Name<input name="firstName" required></label></div><div class="input-row"><label>Last Name<input name="lastName" value="Existing" required></label></div>';
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(check) {
  for (let i = 0; i < 200 && !check(); i++) await tick();
  assert(check(), "Oracle did not resume the current form");
}
async function startup(t, { html = email, getProfile } = {}) {
  const cleanup = [];
  const h = await adapterPage(
    { after: (fn) => cleanup.push(fn) },
    { site: "oracle", html, url: base + "email" },
  );
  const controller = new h.w.AbortController();
  t.after(() => {
    controller.abort();
    cleanup.forEach((fn) => fn());
  });
  const ctx = {
    signal: controller.signal,
    get isInvalid() {
      return controller.signal.aborted;
    },
    onInvalidated: (fn) => controller.signal.addEventListener("abort", fn),
  };
  h.w.JobsPageSession = {
    root: () => h.doc.querySelector("#main"),
    setAutofill() {},
  };
  const options = h.w.JobsAutomatic.observe({
    ctx,
    pageSession: { phase: "idle" },
    getProfile: getProfile || (async () => profile),
    setMessage: (value) => h.phases.push(value),
    autofillSettings: { saveResponses: false, autoSubmit: false },
  });
  const initial = h.w.oracleRunApplication(options);
  const mount = ({ keepRoot = false } = {}) => {
    let root = h.doc.querySelector("#main");
    if (!keepRoot) {
      const next = h.doc.createElement("main");
      next.id = "main";
      if (root) root.replaceWith(next);
      else h.doc.body.append(next);
      root = next;
    }
    root.innerHTML = application;
    return root;
  };
  const navigate = (step = "section/1") => {
    h.w.history.pushState({}, "", base + step);
    h.w.dispatchEvent(new h.w.Event("jobs:locationchange"));
  };
  return { ...h, controller, initial, mount, navigate };
}

for (const keepRoot of [false, true])
  test(`Oracle resumes after login when the URL changes before ${keepRoot ? "rows" : "the root"} mount`, async (t) => {
    const h = await startup(t);
    await h.initial;
    const oldRoot = h.doc.querySelector("#main");
    assert.equal(h.value('[name="email"]'), profile.contactData.email);
    h.navigate();
    await tick();
    assert.equal(
      h.notes.filter((e) => e.type === "auto_step_started").length,
      1,
    );
    h.mount({ keepRoot });
    await until(
      () => h.value('[name="firstName"]') === profile.nameData.firstName,
    );
    await until(
      () => h.notes.filter((e) => e.type === "auto_step_finished").length === 2,
    );
    assert.equal(h.value('[name="lastName"]'), "Existing");
    assert.equal(
      h.notes.filter((e) => e.type === "auto_step_started").length,
      2,
    );
    if (!keepRoot) assert.equal(oldRoot.isConnected, false);
    h.doc.querySelector("#main").append(h.doc.createElement("span"));
    await tick();
    assert.equal(
      h.notes.filter((e) => e.type === "auto_step_started").length,
      2,
    );
  });

test("Oracle discards a replaced form while its Profile is pending and fills only the latest root", async (t) => {
  let release,
    reads = 0;
  const h = await startup(t, {
    getProfile: () => {
      reads++;
      return reads === 1
        ? new Promise((resolve) => (release = resolve))
        : Promise.resolve(profile);
    },
  });
  await until(() => !!release);
  const oldRoot = h.doc.querySelector("#main");
  h.navigate();
  const intermediate = h.mount();
  await tick();
  h.mount();
  release(profile);
  await h.initial;
  await until(
    () => h.value('[name="firstName"]') === profile.nameData.firstName,
  );
  assert.equal(oldRoot.querySelector("input").value, "");
  assert.equal(intermediate.querySelector("input").value, "");
  assert.equal(reads, 2, "superseded pending steps never read a new Profile");
  h.controller.abort();
  h.mount();
  await tick();
  assert.equal(h.value('[name="firstName"]'), "");
  assert.equal(reads, 2);
});

test("Oracle observes a late initial mount and refuses a different posting", async (t) => {
  const h = await startup(t, { html: "" });
  await h.initial;
  h.mount();
  await until(
    () => h.value('[name="firstName"]') === profile.nameData.firstName,
  );
  h.w.history.pushState({}, "", base.replace("/123/", "/456/") + "section/1");
  h.mount();
  await tick();
  assert.equal(h.value('[name="firstName"]'), "");
});

test("Oracle resumes when the new root mounts before the login URL changes during Profile loading", async (t) => {
  let reads = 0,
    release;
  const h = await startup(t, {
    getProfile: () =>
      ++reads === 2
        ? new Promise((resolve) => (release = resolve))
        : Promise.resolve(profile),
  });
  await h.initial;
  const root = h.mount();
  await until(() => !!release);
  h.navigate();
  release(profile);
  await until(
    () => h.value('[name="firstName"]') === profile.nameData.firstName,
  );
  assert.equal(h.doc.querySelector("#main"), root);
  assert.equal(reads, 3);
});
