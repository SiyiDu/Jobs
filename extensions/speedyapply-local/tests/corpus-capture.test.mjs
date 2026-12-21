import { fixtureSource } from "./helpers/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";

import { readerWindow, seedCorpus } from "../scripts/corpus-runner.mjs";
import { webcrypto } from "node:crypto";

const background = await fixtureSource(["corpus-background"], {
  start: ["initializeCorpusBackground"],
  doubles: { "sync-requests": ["JobsRequests"] },
});

test("background archives the sender posting identity without session tokens or claimed page URLs", async () => {
  const dom = readerWindow();
  try {
    const w = dom.window;
    let listener;
    const requests = [];
    Object.defineProperty(w, "crypto", { value: webcrypto });
    w.chrome = {
      runtime: {
        id: "extension",
        onMessage: {
          addListener: (fn) => {
            listener = fn;
          },
        },
      },
    };
    w.JobsRequests = {
      corpusRequest: async (_method, body) => {
        requests.push(body);
        return body.action === "probe" ? { known: false } : { stored: true };
      },
    };
    w.eval(background);
    const page = seedCorpus()[0].page;
    page.jobIdentity = "https://wrong.example/claimed";
    const sender = {
      id: "extension",
      frameId: 1,
      tab: { id: 8, url: "https://careers.example/jobs/12345" },
      url: "https://job-boards.greenhouse.io/embed/job_app?for=example&token=12345&validityToken=PRIVATE_SESSION",
    };
    const call = (from) =>
      new Promise((resolve) =>
        listener({ type: "jobs:corpus-page", value: page }, from, resolve),
      );
    assert((await call(sender)).data.ok);
    const identity =
      "https://job-boards.greenhouse.io/embed/job_app?for=example&token=12345";
    assert.equal(requests[0].jobIdentity, identity);
    assert.equal(requests[1].page.jobIdentity, identity);
    assert(!JSON.stringify(requests).includes("PRIVATE_SESSION"));
    assert(!JSON.stringify(requests).includes("wrong.example"));
    requests.length = 0;
    assert(
      (
        await call({
          ...sender,
          url: "https://unknown.example/apply?token=PRIVATE_SESSION",
        })
      ).data.ok,
    );
    assert.equal(requests[1].page.jobIdentity, "");
    assert(!JSON.stringify(requests).includes("PRIVATE_SESSION"));
  } finally {
    dom.window.close();
  }
});

test("failure pages require a server failure acknowledgement and private UI access", async () => {
  const dom = readerWindow();
  try {
    const w = dom.window;
    let listener;
    let accepted = false;
    const requests = [];
    Object.defineProperty(w, "crypto", { value: webcrypto });
    w.chrome = {
      runtime: {
        id: "extension",
        getURL: (path) => "chrome-extension://extension/" + path,
        onMessage: {
          addListener: (fn) => {
            listener = fn;
          },
        },
      },
    };
    w.JobsRequests = {
      corpusRequest: async (_method, body) => {
        requests.push(body);
        return accepted
          ? { stored: true, failureId: "failure-1" }
          : { stored: true };
      },
    };
    w.eval(background);
    const sender = {
      id: "extension",
      tab: { id: 8 },
      url: "https://jobs.ashbyhq.com/example/job",
    };
    const message = {
      type: "jobs:corpus-page",
      value: seedCorpus()[0].page,
      failure: {
        runId: "run-1",
        documentId: "doc-1",
        fieldIds: ["field-1"],
        reason: "site_error",
      },
    };
    const send = (msg, from = sender) =>
      new Promise((resolve) => listener(msg, from, resolve));
    assert((await send(message)).error);
    accepted = true;
    assert.equal((await send(message)).data.failureId, "failure-1");
    assert(requests.every((item) => item.action === "capture"));
    assert.deepEqual(requests[0].failure, message.failure);
    assert((await send({ type: "jobs:corpus-failures" })).error);
    assert(
      (
        await send(
          { type: "jobs:corpus-failures" },
          {
            id: "extension",
            url: "chrome-extension://extension/diagnostics.html",
          },
        )
      ).data,
    );
  } finally {
    dom.window.close();
  }
});
