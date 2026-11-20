import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readModule } from "./helpers/module-source.mjs";

const sources = await Promise.all(
  [
    "availability-rules",
    "job-match-rules",
    "job-match",
    "job-availability",
  ].map((name) =>
    readModule(
      new URL("../src/custom/" + name + ".js", import.meta.url),
      "utf8",
    ),
  ),
);
const background = await readModule(
  new URL("../src/custom/posting-probe-background.js", import.meta.url),
  "utf8",
);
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
  for (const source of sources) w.eval(source);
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

test("Dayforce standalone bold terminal notice is found among job-description text", async (t) => {
  const quote = "This job posting is no longer available";
  const h = page(
    t,
    "https://jobs.dayforcehcm.com/en-US/example/candidateportal/jobs/1",
    `<div><strong>${quote}</strong><h2>Job Description</h2><p>${"Ordinary description. ".repeat(30)}</p></div>`,
  );
  await h.stable();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].quote, quote);
  assert.equal(h.sent[0].code, "job_missing");
});

test("iCIMS redirected list sends its terminal notice through the shared availability transaction", async (t) => {
  const h = page(
    t,
    "https://careers-example.icims.com/jobs/search?notFound=1",
    '<iframe id="icims_content_iframe" src="/jobs/search?in_iframe=1"></iframe>',
  );
  const frame = h.w.document.querySelector("iframe"),
    child = frame.contentDocument;
  child.defaultView.HTMLElement.prototype.getClientRects = () => [
    { width: 100, height: 30 },
  ];
  child.open();
  child.write(
    '<body><h1 class="iCIMS_Header">Error: The requested job could not be found.</h1><a href="/jobs/999/engineer/job">Open job</a></body>',
  );
  child.close();
  frame.dispatchEvent(new h.w.Event("load"));
  await h.stable();
  assert(h.w.JobsAvailability.unavailable());
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].type, "jobs:availability-observe");
  assert.equal(h.sent[0].code, "job_missing");
  assert.equal(
    h.sent[0].postingUrl,
    undefined,
    "never borrow a search-result job",
  );
});

test("iCIMS recovers an original posting only from the frame that reached the missing-job search", async (t) => {
  const origin = "https://careers-example.icims.com";
  const missingPage = `${origin}/jobs/search?notFound=1`;
  const framePosting = "/jobs/123/example-engineer/job?in_iframe=1";
  for (const { src, childPath, expected } of [
    {
      src: framePosting,
      childPath: "/jobs/search?notFound=1&in_iframe=1",
      expected: `${origin}/jobs/123/job`,
    },
    { src: framePosting, childPath: "/jobs/search?in_iframe=1" },
    {
      src: "https://careers-other.icims.com/jobs/456/job?in_iframe=1",
      childPath: "/jobs/search?notFound=1&in_iframe=1",
    },
  ]) {
    const h = page(
      t,
      missingPage,
      `<iframe id="icims_content_iframe" src="${src}"></iframe>`,
      (message) => ({
        event_id: "original-receipt",
        state: message.type.endsWith("observe") ? "pending" : "removed",
        expires_at: 86400,
      }),
    );
    const frame = h.w.document.querySelector("iframe");
    const child = frame.contentDocument;
    Object.defineProperty(child, "URL", { value: `${origin}${childPath}` });
    child.defaultView.HTMLElement.prototype.getClientRects = () => [
      { width: 100, height: 30 },
    ];
    child.open();
    child.write(
      '<body><h1 class="iCIMS_Header">Error: The requested job could not be found.</h1><a href="/jobs/999/engineer/job">Open job</a></body>',
    );
    child.close();
    frame.dispatchEvent(new h.w.Event("load"));
    await h.stable();
    assert.equal(h.sent[0].postingUrl, expected);
    if (!expected) continue;
    await h.w.JobsAvailability.refresh();
    assert.equal(h.sent[1].type, "jobs:availability-status");
    assert.equal(h.sent[1].postingUrl, expected);
    await h.views.at(-1).onRestore();
    assert.equal(h.sent[2].type, "jobs:availability-restore");
    assert.equal(h.sent[2].postingUrl, expected);
    assert.equal(h.sent[2].eventId, "original-receipt");
  }
});

test("iCIMS ordinary searches, hidden notices and an unrelated host are not terminal", async (t) => {
  for (const [url, html] of [
    [
      "https://careers-example.icims.com/jobs/search?notFound=1",
      "<h1>Search Results</h1>",
    ],
    [
      "https://careers-example.icims.com/jobs/search",
      '<h1 hidden class="iCIMS_Header">Error: The requested job could not be found.</h1>',
    ],
    [
      "https://example.org/jobs/search",
      '<h1 class="iCIMS_Header">Error: The requested job could not be found.</h1>',
    ],
  ]) {
    const h = page(t, url, html);
    await h.stable();
    assert.equal(h.w.JobsAvailability.detect(), null);
    assert.equal(h.views.length, 0);
    assert.equal(h.sent.length, 0);
  }
});

const employer = "https://example.org/careers/job/?gh_jid=123";
const boardFrame =
  '<iframe src="https://job-boards.greenhouse.io/embed/job_board?for=example"></iframe>';
test("Greenhouse embed sends verified posting identity through the shared availability transaction", async (t) => {
  for (const missing of [true, false]) {
    const h = page(t, employer, boardFrame, { missing });
    await tick();
    await h.stable();
    assert.equal(h.sent.length, missing ? 2 : 1);
    assert.equal(h.sent[0].type, "jobs:posting-availability-probe");
    assert.equal(h.w.JobsAvailability.unavailable(), missing);
    if (missing) {
      assert.equal(h.sent[1].type, "jobs:availability-observe");
      assert.equal(h.sent[1].code, "greenhouse_job_missing");
      assert.equal(
        h.sent[1].postingUrl,
        "https://job-boards.greenhouse.io/example/jobs/123",
      );
    } else assert.equal(h.views.length, 0);
  }
});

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
