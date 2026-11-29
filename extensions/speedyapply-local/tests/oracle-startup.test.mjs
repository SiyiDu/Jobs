import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const base =
  "https://fixture.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Test/job/123/apply/";
const email =
  '<main id="main"><div class="input-row"><label>Email Address<input name="email" type="email" required></label></div></main>';
const notice =
  "I acknowledge that I have reviewed the applicant privacy notice";
const emailWithNext = `<main id="main"><section class="apply-flow__content"><form>
  <div class="input-row"><label>Email Address<input name="primary-email" type="email" required></label></div>
  <div class="input-row"><label><input type="checkbox" required>${notice}</label></div>
  <footer class="apply-flow-pagination__buttons">
    <button type="button" class="apply-flow-pagination__button">Cancel</button>
    <button type="submit" class="apply-flow-pagination__button">Next</button>
  </footer></form></section></main>`;
const application =
  '<div class="input-row"><label>First Name<input name="firstName" required></label></div><div class="input-row"><label>Last Name<input name="lastName" value="Existing" required></label></div>';
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(check) {
  const deadline = Date.now() + 5000;
  while (!check() && Date.now() < deadline) await tick();
  assert(check(), "Oracle did not resume the current form");
}
async function startup(
  t,
  { html = email, getProfile, autoNext = false, route = "email", replies } = {},
) {
  const cleanup = [];
  const h = await adapterPage(
    { after: (fn) => cleanup.push(fn) },
    { site: "oracle", html, url: base + route, replies },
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
    autofillSettings: {
      saveResponses: false,
      autoSubmit: false,
      autoClickNextPage: autoNext,
    },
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

for (const [name, route, autoNext, response, clicks, phase] of [
  ["ready email step", "email", true, "Yes", 1, "awaiting-transition"],
  ["automatic next disabled", "email", false, "Yes", 0, "ready-next"],
  ["unresolved acknowledgment", "email", true, undefined, 0, "ai-review"],
  ["application submit", "section/1", true, "Yes", 0, "page-complete"],
]) {
  test(`Oracle makes one guarded Next decision for ${name}`, async (t) => {
    const h = await startup(t, {
      html:
        route === "email"
          ? emailWithNext
          : emailWithNext.replace(">Next<", ">Submit Application<"),
      route,
      autoNext,
      replies: response ? [{ question: notice, response }] : [],
    });
    let presses = 0;
    h.doc.addEventListener("submit", (event) => {
      event.preventDefault();
      presses++;
    });
    await h.initial;
    assert.equal(h.value('[name="primary-email"]'), profile.contactData.email);
    assert.equal(
      h.doc.querySelector('input[type="checkbox"]').checked,
      !!response,
    );
    assert.equal(presses, clicks);
    assert.equal(h.phases.at(-1), phase);
    if (clicks) {
      h.doc.querySelector("#main").outerHTML = emailWithNext;
      await until(
        () =>
          h.notes.filter((event) => event.type === "auto_step_finished")
            .length === 2,
      );
      assert.equal(
        presses,
        1,
        "a remounted email page cannot resend automatically",
      );
      assert.equal(h.phases.at(-1), "ready-next");
    }
  });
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

for (const onePage of [false, true]) {
  test(`Oracle starts the ${onePage ? "one-page" : "paginated"} application after the resume import section mounts`, async (t) => {
    const h = await startup(t, {
      html: emailWithNext,
      autoNext: true,
      replies: [{ question: notice, response: "Yes" }],
    });
    let submits = 0;
    h.doc.addEventListener("submit", (event) => {
      event.preventDefault();
      submits++;
    });
    await h.initial;
    assert.equal(h.phases.at(-1), "awaiting-transition");
    const section = (id, number, content, hidden = false) => {
      const list = onePage ? "div" : "ul",
        item = onePage ? "div" : "li";
      return `<apply-flow-section id="${id}"><div class="apply-flow-section" data-section-number="${number}" ${hidden ? "hidden" : ""}>
        <${list} class="apply-flow-page-list"><${item}>${content}</${item}></${list}>
      </div></apply-flow-section>`;
    };
    h.navigate();
    h.doc.querySelector("#main").innerHTML =
      `<form><div class="apply-flow-page ${onePage ? "apply-flow-page--one-page" : ""}">
      ${section("presection-1", 1, '<input type="file" aria-label="Import your profile from resume">')}
      </div><button type="submit">Submit</button></form>`;
    await tick();
    const starts = () =>
      h.notes.filter((e) => e.type === "auto_step_started").length;
    assert.equal(
      starts(),
      1,
      "the resume importer alone cannot start the application",
    );
    h.doc
      .querySelector(".apply-flow-page")
      .insertAdjacentHTML(
        "beforeend",
        section("section-1", 1, application) +
          section(
            "section-2",
            2,
            '<div class="input-row"><label>Postal Code<input name="postalCode"></label></div>',
            !onePage,
          ),
      );
    await until(
      () => h.notes.filter((e) => e.type === "auto_step_finished").length === 2,
    );
    assert.equal(h.value('[name="firstName"]'), profile.nameData.firstName);
    assert.equal(h.value('[name="lastName"]'), "Existing");
    assert.equal(
      h.value('[name="postalCode"]'),
      onePage ? profile.addressData.postalCode : "",
    );
    assert.equal(starts(), 2);
    assert.equal(submits, 1, "only the email step pressed Next");
  });
}

for (const urlFirst of [true, false]) {
  test(`Oracle follows the active numbered section when ${urlFirst ? "the URL" : "visibility"} changes first`, async (t) => {
    const section = (number, content, hidden = true) =>
      `<div class="apply-flow-section" data-section-number="${number}" style="${hidden ? "display: none" : ""}">
        <ul class="apply-flow-page-list"><li>${content}</li></ul>
      </div>`;
    const h = await startup(t, {
      route: "section/2",
      autoNext: true,
      html: `<main id="main">
        ${section(1, application)}
        ${section(2, '<div class="input-row"><label>Email Address<input type="email" name="email" required></label></div>', false)}
        ${section(
          3,
          `<div role="region" aria-label="E-Signature">
          <div class="input-row"><label>Full Name<input name="fullName" required></label></div>
        </div>`,
        )}
        <button class="apply-flow-pagination__submit-button">Submit</button>
      </main>`,
    });
    let submitted = 0;
    h.doc.querySelector("button").onclick = () => submitted++;
    await h.initial;
    assert.equal(h.value('[name="email"]'), profile.contactData.email);
    assert.equal(h.value('[name="firstName"]'), "");
    const startCount = () =>
      h.notes.filter((event) => event.type === "auto_step_started").length;
    const showFinal = () => {
      h.doc.querySelector('[data-section-number="2"]').style.display = "none";
      h.doc.querySelector('[data-section-number="3"]').style.display = "";
    };
    if (urlFirst) h.navigate("section/3");
    else showFinal();
    await tick();
    assert.equal(startCount(), 1);
    assert.equal(h.value('[name="fullName"]'), "");
    if (urlFirst) showFinal();
    else h.navigate("section/3");
    await until(() => h.value('[name="fullName"]') === "Example Applicant");
    await until(() => h.phases.at(-1) === "page-complete");
    assert.equal(startCount(), 2);
    assert.equal(h.value('[name="firstName"]'), "");
    assert.equal(submitted, 0);
  });
}

for (const autoNext of [true, false])
  test(`Oracle waits for controls inside a rendered section and respects auto-next=${autoNext}`, async (t) => {
    const section =
      '<div class="apply-flow-section" data-section-number="1"><ul class="apply-flow-page-list"><li class="block apply-flow-block--personal-information-basic"><input type="hidden"><span hidden><input></span></li><li><label>Address<input name="addressLine1"></label></li></ul></div>';
    const markup =
      '<main id="main"><apply-flow-section id="presection-1"><div class="apply-flow-section" data-section-number="1"><input type="file"></div></apply-flow-section>' +
      section +
      '<footer class="apply-flow-pagination__buttons"><button type="button" data-qa="applyFlowPaginationNextButton">Next</button><button type="submit">Submit</button></footer></main>';
    const h = await startup(t, { html: markup, autoNext, route: "section/1" });
    let presses = 0,
      submits = 0;
    h.doc.addEventListener("click", (event) => {
      if (event.target.matches("[data-qa]")) presses++;
      if (event.target.type === "submit") submits++;
    });
    await h.initial;
    const runs = () =>
      h.notes.filter((event) => event.type === "auto_step_finished").length;
    assert.equal(runs(), 0);
    h.doc.querySelector(".block").insertAdjacentHTML("beforeend", application);
    await until(() => runs() === 1);
    assert.equal(h.value('[name="firstName"]'), profile.nameData.firstName);
    assert.equal(h.value('[name="lastName"]'), "Existing");
    assert.equal(presses, autoNext ? 1 : 0);
    h.doc.querySelector("#main").outerHTML = markup.replace(
      "</li>",
      application + "</li>",
    );
    await until(() => runs() === 2);
    assert.equal(presses, autoNext ? 1 : 0);
    assert.equal(submits, 0);
  });
