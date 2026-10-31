import test from "node:test";
import assert from "node:assert/strict";
import { canReadAccount } from "../source/account-access.js";
import { readModule } from "./helpers/module-source.mjs";
import { adapterPage } from "./helpers/adapter-run.mjs";

const worker = await readModule(
  new URL("../source/background-api.js", import.meta.url),
  "utf8",
);

for (const [step, html, expected] of [
  [
    "GDPR email entry",
    '<div class="iCIMS_LoginPage"><label>Email<input id="email" type="email"></label></div>',
    { "#email": "applicant@example.test" },
  ],
  [
    "account login",
    '<main class="_widget login"><label>Email<input id="username"></label><label>Password<input id="password" type="password"></label></main>',
    {
      "#username": "applicant@example.test",
      "#password": "synthetic-only",
    },
  ],
]) {
  test(`same-origin iCIMS iframe fills ${step} from the background account configuration`, async (t) => {
    const url = "https://fixture.icims.com/jobs/123/engineer/login";
    const page = await adapterPage(t, {
      site: "icims",
      url: url + "?in_iframe=1",
      html: `<form>${html}<button type="submit">Next</button></form>`,
    });
    const { w, doc } = page;
    const reads = [];
    const stored = {
      autofillAccount: {
        accountEmail: "old@example.test",
        accountPassword: "synthetic-only",
        useProfileEmail: true,
      },
    };
    w.chrome.runtime.onConnect = { addListener() {} };
    w.chrome.runtime.onMessage = { addListener() {}, removeListener() {} };
    w.chrome.storage = {
      local: {
        get: async (keys) => {
          keys = [keys].flat();
          reads.push([...keys]);
          return Object.fromEntries(keys.map((key) => [key, stored[key]]));
        },
      },
    };
    w.canReadAccount = canReadAccount;
    w.JobsTabProfiles = {
      selected: async () => null,
      ensure: async () => ({
        profile: { contactData: { email: "applicant@example.test" } },
      }),
    };
    w.eval(worker);
    const sender = {
      id: "test",
      tab: { id: 1, url },
      url: w.location.href,
      origin: new URL(url).origin,
      frameId: 9,
    };
    let submits = 0;
    doc.querySelector("form").addEventListener("submit", (event) => {
      event.preventDefault();
      submits++;
    });
    // An opaque sandbox is not trusted merely because its URL matches.
    const denied = await w.handle(
      { type: "getAutofillConfig" },
      { ...sender, origin: "null" },
    );
    assert.equal(denied.accountSettings.accountEmail, "");
    assert.equal(denied.accountSettings.accountPassword, undefined);
    assert.equal(denied.accountSettings.canReadLocal, false);
    assert.equal(reads.at(-1).includes("autofillAccount"), false);
    const config = await w.handle({ type: "getAutofillConfig" }, sender);
    assert(reads.at(-1).includes("autofillAccount"));
    assert.equal(config.accountSettings.canReadLocal, true);
    assert.equal(config.accountSettings.accountPassword, undefined);
    assert(!JSON.stringify(config).includes("synthetic-only"));
    // This fixture stays on one login step; other portal steps never mount.
    w.jobsWaitForXPathNodes = (xpath) => {
      const node = w.jobsFindXPath(xpath);
      return node ? Promise.resolve([node]) : new Promise(() => {});
    };
    await w.icimsRunApplication({
      ...config,
      accountSettings: {
        ...config.accountSettings,
        accountPassword: (await w.chrome.storage.local.get("autofillAccount"))
          .autofillAccount.accountPassword,
      },
      setMessage: () => assert.fail("sign-in does not start an answer run"),
      getProfile: () => assert.fail("sign-in uses the account configuration"),
      autofillSettings: { saveApplications: false },
      ctx: { isInvalid: false },
    });
    assert(
      await w.JobsDOMWait.until(
        () =>
          Object.entries(expected).every(
            ([selector, value]) => doc.querySelector(selector).value === value,
          ),
        { timeout: 1000 },
      ),
      "the real adapter and text writer must fill the login fields",
    );
    for (const [selector, value] of Object.entries(expected))
      assert.equal(doc.querySelector(selector).value, value);
    assert.equal(submits, 0, "account entry does not press Next or submit");
    assert.equal(page.requests.length, 0, "account entry never requests AI");
  });
}
