import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

test("wizard navigation belongs to the current form and stops on competing actions", async (t) => {
  const { w, doc } = await adapterPage(t, {
    site: "smartrecruiters",
    url: "https://jobs.smartrecruiters.com/oneclick-ui/company/Example/job/123",
    html: '<button data-test="footer-submit"></button><oc-oneclick-form><button data-test="footer-next"></button><button hidden data-test="footer-submit"></button></oc-oneclick-form>',
  });
  const root = doc.querySelector("oc-oneclick-form");
  const step = w.jobsFormNavigation("smartrecruiters", root, {
    autoClickNextPage: true,
    autoSubmit: true,
  });
  assert.equal(step.action, "next");
  const firstStage = w.jobsFormNavigation(
    "smartrecruiters",
    root,
    { autoClickNextPage: true, autoSubmit: true },
    "next",
  );
  root.lastElementChild.hidden = false;
  assert.equal(step.resolveNavigation().action, "fill");
  root.firstElementChild.disabled = true;
  assert.equal(
    step.resolveNavigation().action,
    "fill",
    "disabled Next must not promote Submit",
  );
  root.firstElementChild.remove();
  assert.equal(step.resolveNavigation().action, "submit");
  assert.equal(firstStage.resolveNavigation().action, "fill");
  assert.equal(step.resolveNavigation().target, root.lastElementChild);
  assert.equal(
    w.jobsFormNavigation("smartrecruiters", root, { autoClickNextPage: true })
      .action,
    "fill",
  );
  const replacement = root.cloneNode(true);
  root.replaceWith(replacement);
  assert.equal(step.resolveNavigation().action, "fill");
});

test("declared application controls honor independent settings and reread an enabled or replaced button", async (t) => {
  for (const [site, url, form] of [
    [
      "freshteam",
      "https://example.freshteam.com/jobs/1",
      '<div id="applicant-form" style="display: block;"><form>',
    ],
    [
      "pinpoint",
      "https://example.pinpointhq.com/postings/1/applications/new",
      '<form id="application-form">',
    ],
    [
      "indeed",
      "https://smartapply.indeed.com/beta/indeedapply/form/questions/1",
      "<main><form>",
    ],
  ]) {
    const p = await adapterPage(t, {
      site,
      url,
      html:
        form +
        '<button type="button">Save draft</button><button type="button" id="action">Continue</button></form>',
    });
    const root = p.doc.querySelector("form"),
      button = p.doc.getElementById("action");
    const flow = (settings) => p.w.jobsFormNavigation(site, root, settings);
    assert.equal(flow({ autoSubmit: true }).action, "fill");
    assert.equal(flow({ autoClickNextPage: true }).target, button);
    assert.equal(flow({ autoClickNextPage: true }).action, "next");
    const run = flow({ autoSubmit: true });
    button.textContent = "Submit application";
    if (site === "indeed") {
      assert.equal(run.resolveNavigation().action, "fill");
      p.w.history.pushState({}, "", "/beta/indeedapply/form/review");
    }
    assert.equal(run.resolveNavigation().action, "submit");
    assert.equal(flow({ autoClickNextPage: true }).action, "fill");
    button.replaceWith(button.cloneNode(true), button.cloneNode(true));
    assert.equal(run.resolveNavigation().action, "fill");
    if (site !== "indeed") {
      root.insertAdjacentHTML(
        "beforeend",
        '<button type="button">Next</button>',
      );
      assert.equal(
        flow({ autoClickNextPage: true, autoSubmit: true }).action,
        "fill",
      );
    }
  }
});

test("turning off autoSubmit while a filled form waits stops the current automatic click", async (t) => {
  const p = await adapterPage(t, {
    site: "pinpoint",
    html: '<form id="application-form"><label>Email<input value="person@example.test"></label><button type="button">Submit application</button></form>',
  });
  const root = p.doc.querySelector("form");
  const listeners = new Set();
  p.w.chrome.storage = {
    onChanged: {
      addListener: (fn) => listeners.add(fn),
      removeListener: (fn) => listeners.delete(fn),
    },
  };
  const settings = { autoSubmit: true, autoClickNextPage: false };
  const phases = [];
  const wrapped = p.w.JobsAutomatic.observe({
    ctx: {},
    autofillSettings: settings,
    getProfile: async () => profile,
    setMessage: (message) => phases.push(message),
  });
  let clicks = 0;
  root.querySelector("button").onclick = () => clicks++;
  const options = p.w.jobsFormNavigation("pinpoint", root, settings);
  assert.equal(options.action, "submit");
  const task = p.w.JobsAutomatic.advance({
    root,
    profile,
    ...options,
    setMessage: wrapped.setMessage,
    fill: () => {
      for (const notify of listeners)
        notify(
          {
            settings: { newValue: { autofillSettings: { autoSubmit: false } } },
          },
          "local",
        );
    },
  });
  await task;
  assert.equal(clicks, 0);
  assert.equal(phases.at(-1), "ready-submit");
  assert.deepEqual(
    p.notes
      .filter((n) => n.type.startsWith("auto_navigation_"))
      .map((n) => n.type),
    ["auto_navigation_switch_off"],
  );
});

test("a disabled replacement stops navigation without recording a click", async (t) => {
  const p = await adapterPage(t, {
    html: '<form><input value="Ready"><button type="button">Submit</button></form>',
  });
  const root = p.doc.querySelector("form");
  const button = root.querySelector("button");
  const replacement = button.cloneNode(true);
  replacement.disabled = true;
  let clicks = 0;
  root.onclick = () => clicks++;
  await p.w.JobsAutomatic.advance({
    root,
    profile,
    action: "submit",
    target: button,
    resolveNavigation: () => ({
      action: "submit",
      target: root.querySelector("button"),
    }),
    verifyNavigation: async () => {
      button.replaceWith(replacement);
    },
  });
  assert.equal(clicks, 0);
  assert.deepEqual(
    p.notes
      .filter((n) => n.type.startsWith("auto_navigation_"))
      .map((n) => n.type),
    ["auto_navigation_target_changed"],
  );
});

test(
  "a single-page form replaced during Profile lookup uses only the current form and late Submit",
  { timeout: 6000 },
  async (t) => {
    const h = await adapterPage(t, {
      site: "jazzhr",
      url: "https://fixture.applytojob.com/apply/test/role",
      html: '<form id="resumator-application-form"><label>First name<input id="resumator-firstname-value"></label></form>',
      modules: { entries: ["source/content/shared/single-page.js"] },
    });
    const { w, doc } = h;
    const old = doc.querySelector("form"),
      fresh = old.cloneNode(true);
    const late = Promise.withResolvers(),
      started = Promise.withResolvers(),
      done = Promise.withResolvers();
    let loads = 0,
      clicks = 0,
      tracks = 0;
    const fills = [];
    w.runSinglePage(
      {
        jobsAdapterId: "jazzhr",
        ctx: {},
        autofillSettings: { autoSubmit: true },
        getProfile: async () => {
          if (++loads === 1) {
            started.resolve();
            await late.promise;
          }
          return profile;
        },
        setMessage: () => {},
      },
      {
        manualControls: [],
        track: () => {
          tracks++;
        },
        fill: async () => {
          fills.push(doc.querySelector("form"));
          w.setTimeout(() => {
            const button = doc.createElement("button");
            button.type = "button";
            button.id = "resumator-submit-resume";
            button.onclick = () => {
              clicks++;
              fresh.replaceWith(fresh.cloneNode(true));
              done.resolve();
            };
            fresh.append(button);
          }, 350);
        },
      },
    );
    await started.promise;
    old.replaceWith(fresh);
    late.resolve();
    await done.promise;
    await new Promise((resolve) => w.setTimeout(resolve, 30));
    assert.deepEqual(fills, [fresh]);
    assert.equal(loads, 2);
    assert.equal(tracks, 1);
    assert.equal(clicks, 1);
  },
);
