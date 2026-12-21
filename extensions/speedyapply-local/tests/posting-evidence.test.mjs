import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const source = await fixtureSource(["job-availability"], {
  start: ["initializeJobAvailability"],
});
const background = await fixtureSource(["posting-probe-background"]);
const tick = () => new Promise((resolve) => setImmediate(resolve));
function page(t, url, html, response = {}) {
  const dom = new JSDOM(html, {
    url,
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const w = dom.window,
    sent = [],
    views = [];
  w.HTMLElement.prototype.getClientRects = () => [{ width: 100, height: 30 }];
  let now = 0;
  w.Date.now = () => now;
  w.chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage: async (msg) => {
        sent.push(msg);
        return typeof response === "function" ? response(msg) : response;
      },
    },
  };
  w.fetch = () => assert.fail("use a stubbed public lookup");
  w.eval(source);
  w.JobsAvailability.attach((view) => views.push(view));
  return {
    w,
    sent,
    views,
    stable: async () => {
      w.JobsAvailability.attach((view) => views.push(view));
      now += 1600;
      w.JobsAvailability.attach((view) => views.push(view));
      await tick();
    },
  };
}

const employer = "https://example.org/careers/job/?gh_jid=123";
const boardFrame =
  '<iframe src="https://job-boards.greenhouse.io/embed/job_board?for=example"></iframe>';

test("an old Greenhouse lookup cannot mark a different URL or replaced board unavailable", async (t) => {
  for (const navigate of [true, false]) {
    let resolve;
    const response = new Promise((done) => {
      resolve = done;
    });
    const h = page(t, employer, boardFrame, (msg) =>
      msg.url === employer ? response : {},
    );
    if (navigate) h.w.history.replaceState({}, "", "/careers/job/?gh_jid=456");
    else h.w.document.querySelector("iframe").remove();
    resolve({ missing: true });
    await tick();
    await h.stable();
    assert.equal(h.w.JobsAvailability.detect(), null);
    assert.equal(h.views.length, 0);
  }
});

test("public probe requires job 404, a valid board and a current top-frame sender", async (t) => {
  const h = page(t, employer, "");
  h.w.eval(background);
  const message = {
    url: employer,
    frames: ["https://job-boards.greenhouse.io/embed/job_board?for=example"],
  };
  const sender = { frameId: 0, url: employer, tab: { id: 1, url: employer } };
  for (const [jobStatus, boardStatus, name, expected] of [
    [404, 200, "Example", true],
    [200, 200, "Example", false],
    [403, 200, "Example", false],
    [500, 200, "Example", false],
    [404, 404, "Example", false],
    [404, 200, "", false],
  ]) {
    const requests = [];
    const result = await h.w.probeMissingPosting(
      message,
      sender,
      async (url, options) => {
        requests.push(url);
        assert.equal(options.credentials, "omit");
        return {
          status: url.includes("/jobs/") ? jobStatus : boardStatus,
          json: async () => ({ name }),
        };
      },
    );
    assert.equal(result.missing, expected);
    assert.equal(
      requests[0],
      "https://boards-api.greenhouse.io/v1/boards/example/jobs/123",
    );
  }
  for (const changedSender of [
    { ...sender, frameId: 2 },
    { ...sender, url: employer + "stale" },
  ])
    assert.equal(
      (
        await h.w.probeMissingPosting(message, changedSender, () =>
          assert.fail("no request"),
        )
      ).missing,
      false,
    );
  for (const frames of [
    ["https://greenhouse.io.evil.example/embed/job_board?for=example"],
    [
      "https://job-boards.greenhouse.io/a",
      "https://job-boards.greenhouse.io/b",
    ],
  ])
    assert.equal(
      (
        await h.w.probeMissingPosting({ ...message, frames }, sender, () =>
          assert.fail("no request"),
        )
      ).missing,
      false,
    );
});
