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
  const deadline = Date.now() + 5000;
  while (!check() && Date.now() < deadline) await tick();
  assert(check(), "Oracle did not resume the current form");
}
async function startup(
  t,
  {
    html = email,
    getProfile,
    autoNext = false,
    autoSubmit = false,
    operator = "person",
    route = "email",
    flow = base,
  } = {},
) {
  const cleanup = [];
  const h = await adapterPage(
    { after: (fn) => cleanup.push(fn) },
    { site: "oracle", html, url: flow + route, operator },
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
      autoSubmit,
      autoClickNextPage: autoNext,
    },
  });
  const initial = h.w.oracleRunApplication(options);
  const mount = () => {
    const old = h.doc.querySelector("#main");
    const root = h.doc.createElement("main");
    root.id = "main";
    if (old) old.replaceWith(root);
    else h.doc.body.append(root);
    root.innerHTML = application;
    return root;
  };
  const navigate = (step = "section/1") => {
    h.w.history.pushState({}, "", flow + step);
    h.w.dispatchEvent(new h.w.Event("jobs:locationchange"));
  };
  return { ...h, controller, initial, mount, navigate };
}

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

test("Oracle final submit follows autoSubmit independently of Next", async (t) => {
  for (const autoSubmit of [false, true]) {
    const h = await startup(t, {
      route: "section/1",
      autoNext: !autoSubmit,
      autoSubmit,
      html: `<main id="main"><form>${application}
      <footer class="apply-flow-pagination__buttons"><button type="submit">Submit application</button></footer>
      </form></main>`,
    });
    let submits = 0;
    h.doc.addEventListener("submit", (event) => {
      event.preventDefault();
      submits++;
    });
    await h.initial;
    assert.equal(submits, Number(autoSubmit), h.phases.join(","));
    if (!autoSubmit) assert.equal(h.phases.at(-1), "ready-submit");
  }
});

test("Oracle stops at the final footer for assisted or unresolved ownership even after a manual Next", async (t) => {
  for (const operator of ["agent", "page-tool", null]) {
    const h = await startup(t, {
      route: "section/3",
      flow: base.replace("/job/", "/jobs/preview/"),
      operator,
      autoSubmit: true,
      html: '<main id="main"></main>',
    });
    await h.initial;
    h.navigate("section/4");
    const root = h.mount();
    root.insertAdjacentHTML(
      "beforeend",
      '<footer class="apply-flow-pagination__buttons"><button class="apply-flow-pagination__submit-button" type="button">Submit</button></footer>',
    );
    let clicks = 0;
    root.querySelector("button").onclick = () => clicks++;
    await until(() => h.phases.includes("ready-submit") || clicks);
    assert.equal(clicks, 0);
    assert.equal(h.value("[name=firstName]"), profile.nameData.firstName);
  }
});

test("Oracle resolves a disabled or replaced footer only after filling the current step", async (t) => {
  for (const paginated of [false, true]) {
    const h = await startup(t, {
      route: "section/1",
      autoNext: paginated,
      autoSubmit: !paginated,
      html: `<main id="main"><form>
        <section class="apply-flow-section" data-section-number="1"><div class="apply-flow-page-list">${application}</div></section>
        <footer class="apply-flow-pagination__buttons">${
          paginated
            ? '<button type="button" data-qa="applyFlowPaginationNextButton">Next</button>'
            : '<button type="submit" disabled>Submit</button>'
        }</footer>
      </form></main>`,
    });
    const footer = h.doc.querySelector("footer");
    const clicks = [];
    footer.addEventListener("click", (event) => {
      event.preventDefault();
      clicks.push(event.target);
    });
    h.doc.querySelector("[name=firstName]").oninput = () => {
      const button = footer.firstElementChild;
      if (paginated) button.replaceWith(button.cloneNode(true));
      else button.disabled = false;
    };
    await h.initial;
    assert.equal(clicks.length, 1, h.phases.join(","));
    assert.equal(clicks[0], footer.firstElementChild);
    if (paginated) {
      const again = h.doc.querySelector("main").cloneNode(true);
      h.doc.querySelector("main").replaceWith(again);
      again.querySelector("button").onclick = () => clicks.push("replay");
      await until(() => h.phases.at(-1) === "ready-next");
      assert.equal(clicks.length, 1);
    }
  }
});

test("Oracle quick email advances once via the nested Next arrow", async (t) => {
  const h = await startup(t, {
    flow: base.replace("/apply/", "/easy-apply/"),
    autoNext: true,
    html: `<main id="main"><section class="quick-apply-flow__content"><form>
      <div class="apply-flow-dialog__content quick-email-verification">
        <div class="input-row"><label>Email<input type="email" name="primary-email" required></label></div>
        <footer class="quick-apply-flow-pagination__buttons">
          <button class="apply-flow-pagination__button" aria-label="Next"></button>
        </footer>
      </div></form></section></main>`,
  });
  let clicks = 0;
  h.doc.addEventListener("submit", (event) => {
    event.preventDefault();
    clicks++;
  });
  await h.initial;
  assert.equal(clicks, 1, h.phases.join(","));
});

test("Oracle easy-apply advances from primary email and fills the numbered section", async (t) => {
  const h = await startup(t, {
    flow: base.replace("/apply/", "/easy-apply/"),
    autoNext: true,
    html: `<main id="main"><div class="apply-flow__content"><form>
      <div class="input-row"><label>What's your email?<input type="email" name="primary-email" required></label></div>
      <footer class="apply-flow-pagination__buttons"><button type="submit" class="apply-flow-pagination__button">Next</button></footer>
    </form></div></main>`,
  });
  let clicks = 0;
  h.doc.addEventListener("submit", (event) => {
    event.preventDefault();
    clicks++;
  });
  await h.initial;
  assert.equal(h.value('[name="primary-email"]'), profile.contactData.email);
  assert.equal(clicks, 1, h.phases.join(","));
  h.navigate();
  h.mount().innerHTML = `<section class="apply-flow-section" data-section-number="1"><div class="apply-flow-page-list">${application}</div></section>`;
  await until(
    () => h.value('[name="firstName"]') === profile.nameData.firstName,
  );
});

test("Oracle follows one real page across bindings, rules and history, then reviews all remaining controls together", async (t) => {
  const h = await adapterPage(t, {
    site: "oracle",
    url: base + "section/1",
    html: `<form>
      <label>Last Name<input name="lastName" required></label>
      <label>Email Address<input type="email" id="contact" required></label>
      <label>Middle Name<input name="middleNames"></label>
      <label>First Name<input name="firstName" required></label>
      <label>Country<input name="country" required></label>
      <div id="address"></div>
      <label>Program code<input name="program" required></label>
      <label>Office code<input name="office" value="Bad" aria-invalid="true" required></label>
      <div role="region" aria-label="Education"><button type="button" class="apply-flow-profile-item-tile__new-tile">Add Education</button></div>
      <div role="radiogroup" aria-label="Select a workshop" aria-required="true">
        <label><input type="radio" name="workshop" hidden>Morning</label>
        <label><input type="radio" name="workshop" hidden>Evening</label>
      </div>
      <label>Additional notes<textarea></textarea></label>
      <div role="region" aria-label="E-Signature"><label>Full Name<input name="fullName" required></label></div>
      <button type="button" id="next">Next</button>
    </form>`,
    ai: () => null,
  });
  const events = [],
    reviews = [];
  h.doc.querySelector("[name=country]").onchange = () => {
    h.doc.querySelector("#address").innerHTML =
      '<label>Postal Code<input name="postalCode" required></label>';
  };
  const send = h.w.chrome.runtime.sendMessage;
  h.w.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "jobs:review-present" && message.data)
      reviews.push(message.data);
    return send(message);
  };
  h.doc.addEventListener("input", ({ target }) =>
    events.push(target.name || target.id),
  );
  h.doc.querySelector("#next").onclick = () => events.push("next");
  const region = h.doc.querySelector("[aria-label=Education]");
  region.querySelector("button").onclick = () => {
    region.innerHTML =
      '<label>School<input name="educationalEstablishment"></label><label>Major<input name="major"></label><button type="button" class="save-btn">Add Education</button>';
    region.querySelector("button").onclick = () => {
      events.push("save");
      region.innerHTML =
        '<article class="apply-flow-profile-item-tile"><div class="apply-flow-profile-item-tile__summary"><span class="apply-flow-profile-item-tile__summary-title">Physics</span><span class="apply-flow-profile-item-tile__summary-subtitle">Example University</span></div></article>';
    };
  };
  await h.fill(
    (w, current) =>
      w.oracleFillApplication(h.doc.querySelector("form"), profile, current),
    { action: "next", selector: "#next" },
  );
  await tick();
  assert.deepEqual(events, [
    "lastName",
    "contact",
    "firstName",
    "country",
    "postalCode",
    "educationalEstablishment",
    "major",
    "save",
    "fullName",
  ]);
  assert.equal(h.value("[name=office]"), "Bad");
  assert.deepEqual(
    h.requests.map((request) =>
      Array.from(request.fields, (field) => field.question),
    ),
    [["Program code", "Select a workshop"]],
  );
  assert.equal(new Set(reviews.map((review) => review.id)).size, 1);
  assert.deepEqual(
    Array.from(reviews.at(-1).items, (item) => [
      item.question,
      item.editor?.kind,
    ]),
    [
      ["Program code", "text"],
      ["Office code", "text"],
      ["Select a workshop", "buttons"],
    ],
  );
  const review = h.w.JobsAIReview,
    root = h.doc.querySelector("form");
  h.doc.querySelector("[name=office]").oninput = (event) =>
    event.target.removeAttribute("aria-invalid");
  for (const [item, value] of reviews
    .at(-1)
    .items.map((item, i) => [item, ["A", "B", "Evening"][i]])) {
    const state = review.remoteState(root);
    const live = state.items.find(({ fieldId }) => fieldId === item.fieldId);
    const result = await review.remoteAnswer(
      root,
      state.id,
      live.itemId,
      { version: live.version, value },
      () => true,
    );
    assert.equal(result.ok, true, result.error);
  }
  assert.equal(events.includes("next"), false);
  assert.equal(await review.confirm(), true);
  assert.equal(h.value("[name=office]"), "B");
  assert.equal(h.doc.querySelectorAll("[name=workshop]")[1].checked, true);
  assert.equal(h.requests.length, 1);
  assert.equal(events.filter((event) => event === "next").length, 1);
  assert.equal(review.pending(), false);
});

test("a rejected required history value stays editable while later fields and the rest of the page finish", async (t) => {
  const h = await adapterPage(t, {
    site: "oracle",
    url: base + "section/1",
    html: `<form><div role="region" aria-label="Education"><button type="button" class="apply-flow-profile-item-tile__new-tile">Add Education</button></div>
    <label>First Name<input name="firstName" required></label>
    <label>Program code<input name="program" required></label></form>`,
    ai: () => null,
  });
  const root = h.doc.querySelector("form"),
    region = root.firstElementChild;
  region.firstElementChild.onclick = () => {
    region.innerHTML =
      '<label>Major<input name="major" required></label><label>School<input name="educationalEstablishment"></label><button type="button" class="save-btn">Save</button>';
    region.querySelector("[name=major]").onchange = (event) => {
      event.target.value = "";
    };
  };
  await h.fill((w, current) => w.oracleFillApplication(root, profile, current));
  assert.equal(
    h.value("[name=educationalEstablishment]"),
    profile.educationData[0].school,
  );
  assert.equal(h.value("[name=firstName]"), profile.nameData.firstName);
  assert.deepEqual(
    h.requests.flatMap((request) =>
      Array.from(request.fields, (field) => field.question),
    ),
    ["Program code"],
  );
  assert.equal(h.w.JobsAIReview.remoteState(root)?.items.length, 2);
  assert.equal(region.querySelector(".save-btn")?.isConnected, true);
});

test("Oracle resolves extra editor questions before saving, then rechecks the whole page before Next", async (t) => {
  const h = await adapterPage(t, {
    site: "oracle",
    url: base + "section/1",
    html: `<form>${application}<div role="region" aria-label="Education"><button type="button" class="apply-flow-profile-item-tile__new-tile">Add Education</button></div><button type="button" id="next">Next</button></form>`,
    replies: [{ question: "Program code", response: "ABC" }],
  });
  const region = h.doc.querySelector("[role=region]");
  const events = [];
  h.doc.querySelector("#next").onclick = () => events.push("next");
  region.querySelector("button").onclick = () => {
    events.push("open");
    region.innerHTML =
      '<label>School<input name="educationalEstablishment"></label><label>Major<input name="major"></label><label>Program code<input name="program" required></label><button class="save-btn" type="button">Add Education</button>';
    region.querySelector("button").onclick = () => {
      events.push(h.value("[name=program]"));
      region.innerHTML =
        '<article class="apply-flow-profile-item-tile"><div class="apply-flow-profile-item-tile__summary"><span class="apply-flow-profile-item-tile__summary-title">Physics</span><span class="apply-flow-profile-item-tile__summary-subtitle">Example University</span></div></article>';
    };
  };
  await h.fill(
    (w, current) =>
      w.oracleFillApplication(h.doc.querySelector("form"), profile, current),
    { action: "next", selector: "#next" },
  );
  assert.deepEqual(
    events,
    ["open", "ABC", "next"],
    JSON.stringify({ events, phases: h.phases, notes: h.notes.slice(-10) }),
  );
});

test("Oracle stops before navigation when a new import claims the same school during editing", async (t) => {
  const h = await adapterPage(t, {
    site: "oracle",
    url: base + "section/1",
    html: `<form>${application}<div role="region" aria-label="Education"><button type="button" class="apply-flow-profile-item-tile__new-tile">Add Education</button></div><button type="button" id="next">Next</button></form>`,
  });
  const region = h.doc.querySelector("[role=region]"),
    events = [];
  h.doc.querySelector("#next").onclick = () => events.push("next");
  region.querySelector("button").onclick = () => {
    events.push("open");
    region.innerHTML =
      '<label>School<input name="educationalEstablishment"></label><label>Major<input name="major"></label><button class="save-btn" type="button">Add Education</button>';
    region.querySelector("button").onclick = () => events.push("save");
    region.querySelector("[name=educationalEstablishment]").oninput = () => {
      if (region.querySelector("article")) return;
      events.push("import");
      region.insertAdjacentHTML(
        "afterbegin",
        '<article hidden class="apply-flow-profile-item-tile"><div class="apply-flow-profile-item-tile__summary"><span class="apply-flow-profile-item-tile__summary-title">Bachelors</span><span class="apply-flow-profile-item-tile__summary-subtitle">Example University</span></div></article>',
      );
    };
  };
  await h.fill(
    (w, current) =>
      w.oracleFillApplication(h.doc.querySelector("form"), profile, current),
    { action: "next", selector: "#next" },
  );
  assert.deepEqual(events, ["open", "import"]);
  assert.equal(h.phases.at(-1), "complete-manually", JSON.stringify(h.phases));
});

test("Oracle quick import chooser follows auto Next once and skips resume import", async (t) => {
  for (const autoNext of [false, true]) {
    const h = await startup(t, {
      flow: base.replace("/apply/", "/easy-apply"),
      route: "",
      autoNext,
      html: '<main id="main"></main>',
    });
    const root = h.doc.querySelector("#main");
    const clicks = [];
    root.addEventListener("click", (event) => {
      event.preventDefault();
      clicks.push(event.target.textContent);
    });
    const chooser = `<section class="quick-apply-flow__content">
      <input type="file" id="quickProfileImport"><button>Apply with Indeed</button>
      <a class="quick-apply-flow__manually--link" href="#">manually</a></section>`;
    root.innerHTML = chooser;
    await until(() =>
      autoNext ? clicks.length : h.phases.includes("ready-next"),
    );
    const phasesBeforeRemount = h.phases.length;
    root.innerHTML = chooser;
    await until(() =>
      h.phases.slice(phasesBeforeRemount).includes("ready-next"),
    );
    h.navigate("/section/1");
    root.innerHTML = `<section class="apply-flow-section" data-section-number="1"><div class="apply-flow-page-list">${application}</div></section>`;
    await until(
      () => h.value('[name="firstName"]') === profile.nameData.firstName,
    );
    assert.deepEqual(clicks, autoNext ? ["manually"] : []);
    h.controller.abort();
  }
});
