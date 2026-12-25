import test from "node:test";
import assert from "node:assert/strict";
import {
  gmailMonitor,
  initializeGmail,
} from "../src/custom/gmail-background.js";
import { gmailSettings } from "../src/custom/gmail-client.js";
import { matchMail, mailTarget } from "../src/custom/gmail-match.js";
import { isMailHelper } from "../src/custom/gmail-workday.js";
import { statusGroup, statusText } from "../src/custom/status-catalog.js";

const address = "applicant@example.test";
const base = "https://alpha.wd5.myworkdayjobs.com";
const activation = base + "/en-US/Careers/activate/synthetic-example/";
const greenhouse = "https://job-boards.greenhouse.io/acme/jobs/42";
const oracle =
  "https://example.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/52/apply/email";
const samples = {
  workday: [
    "Verify your candidate account",
    "otp.workday.com",
    '<a href="' + activation + '">Verify</a>',
  ],
  greenhouse: [
    "Security code for your application to Acme, Inc.",
    "us.greenhouse-mail.io",
    "<p>Your security code is</p><div>aB2cD4f6</div>",
  ],
  oracle: [
    "Take action to confirm your identity",
    "workflow.mail.us2.cloud.oracle.com",
    "Your verification code is: 012345",
  ],
};
function message(
  kind,
  {
    id = kind,
    date = Date.now(),
    auth,
    recipient = address,
    from,
    subject,
    body,
  } = {},
) {
  const [title, domain, html] = samples[kind];
  return {
    id,
    internalDate: String(date),
    payload: {
      headers: Object.entries({
        "Delivered-To": recipient,
        From: from || "Beta Careers <noreply@" + domain + ">",
        Subject: subject || title,
        "Authentication-Results":
          auth || "mx.google.com; dmarc=pass (p=REJECT) header.from=" + domain,
      }).map(([name, value]) => ({ name, value })),
      parts: [
        {
          mimeType: "text/html",
          body: { data: Buffer.from(body || html).toString("base64url") },
        },
      ],
    },
  };
}
const wait = (kind) => ({
  kind,
  since: Date.now() - 5000,
  scope: "workday:alpha",
  company: kind === "greenhouse" ? "Acme" : "Beta",
});

test("only one fresh signed message for one employer and mailbox is eligible", () => {
  const a = wait("greenhouse"),
    b = wait("workday"),
    c = wait("oracle");
  const messages = Object.keys(samples).map((kind) => message(kind));
  const hit = matchMail([a, b, c], [...messages, ...messages], address);
  assert.equal(hit.get(a).code, "aB2cD4f6");
  assert.equal(hit.get(b).link, activation);
  assert.equal(hit.get(c).code, "012345");
  assert.equal(
    matchMail(
      [a, b, c],
      [
        message("greenhouse", { date: a.since - 1 }),
        message("greenhouse", {
          id: "ineligible",
          recipient: "someone@example.test",
        }),
        message("greenhouse", {
          id: "spoof",
          auth: "mx.google.com; dmarc=fail header.from=us.greenhouse-mail.io",
        }),
        message("workday", { body: activation.replace("alpha.", "beta.") }),
        message("oracle", {
          from: "Other Careers <noreply@workflow.mail.us2.cloud.oracle.com>",
        }),
      ],
      address,
    ).size,
    0,
  );
  assert.equal(matchMail([a, { ...a }], messages, address).get(a), null);
  assert.equal(
    matchMail(
      [a],
      [message("greenhouse"), message("greenhouse", { id: "again" })],
      address,
    ).get(a),
    null,
  );
  assert.equal(
    matchMail(
      [c],
      [message("oracle", { body: "<p>111111</p><p>222222</p>" })],
      address,
    ).get(c),
    null,
  );
});
test("reject reset, tracking, redirect and off-tenant links, and non-ATS frames", () => {
  const a = wait("workday");
  for (const body of [
    activation.replace("activate", "reset"),
    activation + "?url=https://example.test",
    activation.replace("jobs.com", "jobs.com.evil.test"),
    activation.replace("https", "http"),
    "https://example.test/activate/x",
    activation.replace("alpha.", "beta."),
  ]) {
    assert.equal(
      matchMail([a], [message("workday", { body })], address).size,
      0,
    );
  }
  assert.equal(
    mailTarget({
      documentUrl: greenhouse.replace(
        "greenhouse.io",
        "greenhouse.io.evil.test",
      ),
      phase: "email-verification",
      verification: { length: 8 },
    }),
    null,
  );
  assert.equal(
    mailTarget({
      documentUrl: oracle.replace("apply/email", "apply/profile"),
      phase: "email-verification",
      verification: { length: 6, numeric: true },
    }),
    null,
  );
  const shared =
    "https://wd5.myworkdaysite.com/en-US/recruiting/alpha/Careers/login";
  assert.equal(
    mailTarget({
      documentUrl: shared,
      url: shared,
      phase: "account-verification",
    }).scope,
    a.scope,
  );
  assert.equal(
    matchMail(
      [a],
      [
        message("workday", {
          body: activation + "?redirect=https://example.test",
          auth: "mx.google.com; dmarc=pass header.from=workday.com",
        }),
      ],
      address,
    ).get(a).link,
    activation,
  );
  const b = wait("greenhouse"),
    c = wait("oracle");
  assert.equal(
    matchMail(
      [b],
      [
        message("greenhouse", {
          body: "<div>Copy this security code into your application:</div><p>AbCdEfGh</p><p>Continue</p>",
        }),
      ],
      address,
    ).get(b).code,
    "AbCdEfGh",
  );
  assert.equal(
    matchMail(
      [c],
      [
        message("oracle", {
          body: "<p>Please use this code to confirm your identity on Beta careers site: 012345</p>",
        }),
      ],
      address,
    ).get(c).code,
    "012345",
  );
});

test("Oracle checks the verified parent domain and code cue, never a requisition number", () => {
  const c = wait("oracle");
  const branded = {
    from: "Beta Group <no-reply@careers.beta.com>",
    auth: "mx.google.com; dmarc=pass header.from=beta.com",
    body: "<p>Job 345678</p><p>Confirm your identity using this code:</p><p>012345</p><p>Beta Recruiting Team.</p>",
  };
  const match = (changes) =>
    matchMail(
      [c],
      [message("oracle", { ...branded, ...changes })],
      address,
    ).get(c);
  assert.equal(match({}).code, "012345");
  assert(!match({ auth: "mx.google.com; dmarc=pass header.from=other.com" }));
  assert(!match({ body: branded.body.replace("Beta", "Other") }));
  assert(!match({ body: branded.body.replace("012345", "hidden") }));
  assert.equal(
    mailTarget({
      documentUrl: oracle.replace(".us2.", "."),
      phase: "email-verification",
      verification: { numeric: true, length: 6 },
    }).kind,
    "oracle",
  );
});

test("Oracle workflow templates without a brand require the exact requesting tenant", () => {
  const target = {
    ...wait("oracle"),
    ...mailTarget({
      documentUrl: oracle.replace("/job/", "/jobs/preview/"),
      phase: "email-verification",
      verification: { numeric: true, length: 6 },
    }),
  };
  const domain = "workflow.email.us-phoenix-1.ocs.oraclecloud.com";
  const from = "example.fa.sender@" + domain;
  const body = "<p>Confirm your identity using this code: 012345.</p>";
  const match = (change, waits = [target]) =>
    matchMail(
      waits,
      [
        message("oracle", {
          subject: "Confirm your identity",
          from,
          auth: "mx.google.com; dmarc=pass header.from=" + domain,
          body,
          ...change,
        }),
      ],
      address,
    ).get(target);
  assert.equal(target.tenant, "example");
  assert.equal(
    match({ body: body + "<p>The Office of Recruitment and Retention</p>" })
      ?.code,
    "012345",
  );
  assert.equal(
    match({
      body: "<p>Use the one-time pass code : 012345</p><p>Candidate Experience site Recruiting Team.</p>",
    })?.code,
    "012345",
  );
  assert(!match({ from: "Beta Careers <other.fa.sender@" + domain + ">" }));
  assert(!match({ from: "Other Careers <" + from + ">" }));
  assert(!match({ body: body + "<p>Other Recruiting Team.</p>" }));
  assert(!match({ from: "other.fa.sender@" + domain }));
  assert(!match({ from: "example.fa.sender@workflow.fake.test" }));
  assert(!match({ auth: "mx.google.com; dmarc=fail header.from=" + domain }));
  assert(!match({ recipient: "other@example.org" }));
  assert(!match({ date: target.since - 1 }));
  assert(!match({}, [target, { ...target }]));
  assert.equal(
    match({}, [target, { ...target, tenant: "other" }])?.code,
    "012345",
  );
});

test("Oracle branded action requests need matching subject, sender, domain and identity cue", () => {
  const target = wait("oracle");
  const match = (change) =>
    matchMail(
      [target],
      [
        message("oracle", {
          subject: "Action Needed Regarding Your Beta Application",
          from: '"Talent Acquisition – Beta" <noreply@beta.com>',
          auth: "mx.google.com; dmarc=pass header.from=beta.com",
          body: "<p>You must confirm your identity using the one-time passcode: <b>012345</b></p>",
          ...change,
        }),
      ],
      address,
    ).get(target);
  assert.equal(match({})?.code, "012345");
  assert(!match({ body: "Your application code: 012345" }));
  assert(!match({ subject: "Action Needed Regarding Your Other Application" }));
  assert(!match({ from: "Talent Acquisition – Other <recruiting@beta.com>" }));
  assert(
    !match({
      from: "Talent Acquisition – Beta <team@other.com>",
      auth: "mx.google.com; dmarc=pass header.from=other.com",
    }),
  );
});

test("Oracle department suffixes preserve employer, sender and signature boundaries", () => {
  const target = wait("oracle");
  function match(sender, company = "beta", signature = "") {
    const mail = message("oracle", {
      from: sender + " <noreply@" + company + ".com>",
      auth: "mx.google.com; dmarc=pass header.from=" + company + ".com",
      body: "<p>Verification code: 012345</p><p>" + signature + "</p>",
    });
    return matchMail([target], [mail], address).get(target);
  }
  for (const sender of [
    "Beta Human Resources",
    "Beta – HR Team",
    "Beta HR Department",
    "Beta Recruiting",
  ]) {
    assert.equal(match(sender)?.code, "012345");
  }
  assert(!match("Beta Human Resources", "other"));
  assert(!match("Other Human Resources"));
  assert(!match("Beta HR", "beta", "Other Recruiting Team"));
  assert(!match("Beta HR Services"));
});

test("Oracle does not treat text above an unbranded recruiting signature as the employer", () => {
  const target = wait("oracle");
  const mail = message("oracle", {
    subject: "Confirm your identity",
    from: "Beta Human Resources <noreply@beta.com>",
    auth: "mx.google.com; dmarc=pass header.from=beta.com",
    body: "<p>Use the one-time pass code : 012345</p><p>Sincerely,<br>Recruiting Team.</p>",
  });

  assert.equal(matchMail([target], [mail], address).get(target)?.code, "012345");
});

test("Oracle routes a directly delivered code by environment before checking company text", () => {
  const relay = "smtp2.email.us-phoenix-1.ocs.oraclecloud.com";
  const target = {
    ...wait("oracle"),
    company: "",
    tenant: "fa-example-saasfaprod1",
  };
  const other = { ...target, company: "Beta", tenant: "other" };
  const auth =
    "mx.google.com; dkim=pass header.i=@beta.com; dmarc=pass header.from=beta.com";
  const server = "Oracle Communications Messaging Server 8.1";
  const delivery = `from ${relay} (${relay}. [192.0.2.1]) by mx.google.com with ESMTPS`;
  const signing = `from dkim-sign.oraclecloud.com by ${relay} (${server})`;
  const submission = `from example-auxvm2.example1.mdt01phx01prd.oraclevcn.com (nlb-outbound-smtp.mta.email.oraclevcn.com [192.0.2.2]) by ${relay} (${server}) with ESMTPSA`;
  const match = (
    waits,
    { trace = [delivery, signing, submission], ...options } = {},
  ) => {
    const mail = message("oracle", {
      subject: "Confirm your identity",
      from: "Beta Human Resources <noreply@beta.com>",
      auth,
      body: "<p>Verification code: 012345</p><p>Shared Services Recruiting Team.</p>",
      ...options,
    });
    for (const value of ["by 192.0.2.3 with SMTP", ...trace]) {
      mail.payload.headers.push({ name: "Received", value });
    }
    return matchMail(waits, [mail], address);
  };

  assert.equal(match([target, other]).get(target)?.code, "012345");
  assert(!match([other], { body: "Verification code: 012345" }).has(other));
  assert.equal(
    match([target, { ...target, tenant: "example" }]).get(target),
    null,
  );
  assert(!match([target], { auth: auth.replace("dkim=pass", "dkim=fail") }).size);
  assert(!match([target], { trace: [delivery, submission] }).size);
  assert(
    !match([target], {
      trace: [delivery, signing, submission.replace("with ESMTPSA", "with ESMTP")],
    }).size,
  );
});

test("Oracle assigns concurrent codes by employer evidence in any message order", () => {
  const lab = { ...wait("oracle"), company: "Western Research Laboratory" };
  const retailer = { ...wait("oracle"), company: "Northstar" };
  const direct = wait("oracle");
  const labMail = message("oracle", {
    id: "lab",
    from: "Staffing <staffing@wrl.gov>",
    auth: "mx.google.com; dmarc=pass header.from=wrl.gov",
    subject: "Confirm your identity",
    body: "<p>Apply for jobs at Western Research Laboratory.</p><p>Confirm your identity using this one-time pass code: 123456</p>",
  });
  const retailMail = message("oracle", {
    id: "retail",
    from: "Northstar Careers <no-reply@northstar-careers.com>",
    auth: "mx.google.com; dmarc=pass header.from=northstar-careers.com",
    subject:
      "You're almost there! Please confirm your identity at Northstar Inc.",
    body: "Please confirm your identity using this one-time code: 234567",
  });
  const workflowMail = message("oracle", { id: "workflow" });
  const cases = [labMail, workflowMail, retailMail];
  for (const mails of [cases, [...cases].reverse()]) {
    const matches = matchMail([retailer, lab, direct], mails, address);
    assert.equal(matches.get(lab)?.id, "lab");
    assert.equal(matches.get(lab)?.code, "123456");
    assert.equal(matches.get(retailer)?.id, "retail");
    assert.equal(matches.get(retailer)?.code, "234567");
    assert.equal(matches.get(direct)?.id, "workflow");
  }
});

test("Oracle domain aliases require both employer text and unique attribution", () => {
  const lab = { ...wait("oracle"), company: "Western Research Laboratory" };
  const other = { ...lab, company: "Woodland Research Laboratory" };
  const options = {
    from: "Staffing <staffing@wrl.gov>",
    auth: "mx.google.com; dmarc=pass header.from=wrl.gov",
    subject: "Confirm your identity",
    body: "Western Research Laboratory. Your verification code is: 123456",
  };
  for (const change of [
    { body: "Your verification code is: 123456" },
    { body: "Western Research Laboratorywide. Verification code: 123456" },
    {
      from: "Staffing <staffing@unrelated.gov>",
      auth: "mx.google.com; dmarc=pass header.from=unrelated.gov",
    },
    { auth: "mx.google.com; dmarc=fail header.from=wrl.gov" },
    { from: "Another Employer <staffing@wrl.gov>" },
    { date: lab.since - 1 },
  ]) {
    assert.equal(
      matchMail([lab], [message("oracle", { ...options, ...change })], address)
        .size,
      0,
    );
  }
  const ambiguous = message("oracle", {
    ...options,
    body: options.body + ". Woodland Research Laboratory.",
  });
  const matches = matchMail([lab, other], [ambiguous], address);
  assert.equal(matches.get(lab), null);
  assert.equal(matches.get(other), null);
  const signed = message("oracle", {
    ...options,
    from: "WRL Careers <staffing@wrl.gov>",
    body: "Your verification code is: 123456\nWestern Research Laboratory Recruiting Team.",
  });
  assert.equal(matchMail([lab], [signed], address).get(lab)?.code, "123456");
});

test("Oracle two-letter domains require the full employer in the sender and message", () => {
  const target = { ...wait("oracle"), company: "Cedar Grove" };
  const other = { ...target, company: "Canyon Group" };
  const options = {
    from: "Cedar Grove Recruiting <no-reply@recruiting.cg.com>",
    auth: "mx.google.com; dmarc=pass header.from=cg.com",
    subject: "Confirm your identity",
    body: "Your one-time pass code: 123456\nCedar Grove",
  };
  const match = (changes) =>
    matchMail(
      [target, other],
      [message("oracle", { ...options, ...changes })],
      address,
    );

  assert.equal(match({}).get(target)?.code, "123456");
  assert(!match({}).has(other));
  assert(!match({ from: "CG Recruiting <no-reply@recruiting.cg.com>" }).size);
  assert(!match({ body: "Your one-time pass code: 123456" }).size);
});

function storage(data) {
  return {
    async get(keys) {
      return structuredClone(
        Object.fromEntries([keys].flat().map((k) => [k, data[k]])),
      );
    },
    async set(values) {
      Object.assign(data, structuredClone(values));
    },
    async remove(key) {
      delete data[key];
    },
  };
}
const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await pause(10);
  }
  assert.fail("timed out");
}
function fixture(t) {
  const session = {},
    local = { autofillAccount: { useProfileEmail: true } },
    tabs = new Map(),
    calls = [],
    writes = [],
    advances = [],
    prompts = [],
    created = [],
    removed = [],
    listeners = [];
  const status = (id) => session["jobsPanel:" + id + ":status"];
  const add = (id, kind) => {
    const url =
      kind === "greenhouse"
        ? greenhouse
        : kind === "oracle"
          ? oracle
          : base + "/Careers/login";
    const tab = { id, windowId: 10, url, status: "complete", active: false };
    tabs.set(id, tab);
    local["jobsApplicationRun:" + id] = { id: "run-" + id, state: "started" };
    session["profile_" + id] = {
      id: "profile",
      profile: { contactData: { email: address } },
    };
    const item = {
      id: "source-" + id,
      documentId: "doc-" + id,
      run: "started",
      url,
      documentUrl: url,
      phase: kind === "workday" ? "account-verification" : "email-verification",
      mailSince: Date.now() - 5000,
      mailStage: "",
    };
    if (kind !== "workday")
      item.verification = {
        id: "challenge-" + id,
        length: kind === "oracle" ? 6 : 8,
        numeric: kind === "oracle",
      };
    session["jobsPanel:" + id + ":status"] = item;
    return item;
  };
  let cleared = 0;
  const event = { addListener() {} };
  const chrome = {
    identity: {
      getAuthToken: async ({ interactive }) => {
        prompts.push(interactive);
        return { token: "synthetic-access" };
      },
      removeCachedAuthToken: async () => {
        cleared++;
      },
      clearAllCachedAuthTokens: async () => {
        cleared++;
      },
    },
    storage: {
      session: storage(session),
      local: storage(local),
      onChanged: event,
    },
    runtime: {
      id: "jobs",
      getURL: (file) => "chrome-extension://jobs/" + file,
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
    alarms: {
      onAlarm: event,
      clear: async () => true,
      get: async () => undefined,
      create: async () => {},
    },
    tabs: {
      onUpdated: event,
      async query() {
        return [...tabs.values()];
      },
      async get(id) {
        if (!tabs.has(id)) throw Error("closed");
        return tabs.get(id);
      },
      async create(options) {
        created.push(options);
        const tab = {
          ...options,
          id: 100 + created.length,
          status: "complete",
        };
        tabs.set(tab.id, tab);
        return tab;
      },
      async update(id, change) {
        assert(await isMailHelper(id));
        assert.equal(change.url, activation);
        assert.deepEqual(Object.keys(change), ["url"]);
        return Object.assign(tabs.get(id), change);
      },
      async remove(id) {
        removed.push(id);
        tabs.delete(id);
      },
      async sendMessage(id, msg, target) {
        if (!tabs.has(id)) throw Error("closed");
        const row = status(id);
        if (
          msg.mailSince !== row.mailSince ||
          target.documentId !== row.documentId ||
          msg.id !== row.id ||
          msg.documentUrl !== row.documentUrl
        )
          return { error: "stale" };
        if (msg.action === "mail-progress") row.mailStage = msg.stage;
        if (msg.advance) advances.push(id);
        if (msg.action === "fill-verification") writes.push([id, msg.code]);
        return { ok: true };
      },
    },
  };
  const api = {
    session,
    local,
    tabs,
    calls,
    writes,
    advances,
    prompts,
    created,
    removed,
    add,
    status,
    chrome,
    listeners,
    messages: [],
    get cleared() {
      return cleared;
    },
  };
  const original = globalThis.fetch;
  globalThis.chrome = chrome;
  globalThis.fetch = async (url, options) => {
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer synthetic-access");
    const path = new URL(url);
    if (path.host === "pubsub.googleapis.com") {
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "error");
      const prefix =
        "/v1/projects/jobs-mail-518223/subscriptions/jobs-gmail-events-sub:";
      if (path.pathname === prefix + "pull") {
        assert.equal(
          path.searchParams.get("fields"),
          "receivedMessages(ackId)",
        );
        api.pulls ||= [];
        const notification = Promise.withResolvers();
        api.pulls.push(notification);
        options.signal.addEventListener(
          "abort",
          () => notification.reject(Error("closed")),
          { once: true },
        );
        return Response.json(await notification.promise);
      }
      assert.equal(path.pathname, prefix + "acknowledge");
      api.acks = JSON.parse(options.body).ackIds;
      return Response.json({});
    }
    assert.equal(path.host, "gmail.googleapis.com");
    if (path.pathname.endsWith("/profile"))
      return Response.json({ emailAddress: address });
    if (api.fail) return new Response(null, { status: 401 });
    if (path.pathname.endsWith("/watch")) {
      assert.equal(JSON.parse(options.body).labelFilterBehavior, "INCLUDE");
      return Response.json({ historyId: "100" });
    }
    if (path.pathname.endsWith("/stop"))
      return new Response(null, { status: 204 });
    if (path.pathname.endsWith("/history")) {
      api.cursors ||= [];
      api.cursors.push(path.searchParams.get("startHistoryId"));
      return Response.json({
        historyId: "120",
        history: [
          {
            messagesAdded: api.messages.map(({ id }) => ({ message: { id } })),
          },
        ],
      });
    }
    if (path.pathname.endsWith("/messages")) {
      calls.push(path.searchParams.get("q"));
      await api.gate;
      return Response.json({
        messages: api.messages.map(({ id }) => ({ id })),
      });
    }
    return Response.json(
      api.messages.find((m) => path.pathname.endsWith("/" + m.id)),
    );
  };
  t.after(() => {
    delete globalThis.chrome;
    globalThis.fetch = original;
  });
  api.poll = gmailMonitor(async (posting) => ({
    state: "matched",
    company: posting === greenhouse ? "Acme" : "Beta",
  }));
  return api;
}

test("Oracle mail waits for a late Profile and rejects a mismatched mailbox", async (t) => {
  const h = fixture(t);
  await gmailSettings("connect");
  const waiting = h.add(1, "oracle");
  const mismatch = h.add(2, "oracle");
  const inactive = h.add(3, "oracle");
  const profile = h.session.profile_1;
  delete h.session.profile_1;
  h.session.profile_2.profile.contactData.email = "other@example.test";
  delete h.local["jobsApplicationRun:3"];
  h.messages = [message("oracle")];

  assert.equal(await h.poll(), true);
  assert.equal(waiting.mailStage, "mail-wait-binding");
  assert.equal(mismatch.mailStage, "mail-account");
  assert.equal(inactive.mailStage, "mail-binding");
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.writes, []);

  h.session.profile_1 = profile;
  await h.poll();
  await until(() => waiting.mailStage === "mail-filled");
  assert.deepEqual(h.writes, [[1, "012345"]]);
});

test("a transient Gmail error stays in progress until the next successful read", async (t) => {
  const h = fixture(t);
  await gmailSettings("connect");
  const row = h.add(1, "greenhouse");
  const fetchMail = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 503 });
  await h.poll();
  assert.equal(row.mailStage, "mail-wait-retry");
  assert.equal(statusGroup(row.mailStage), "working");
  assert.doesNotMatch(statusText(row.mailStage), /失败/);
  assert.equal(h.writes.length, 0);
  globalThis.fetch = fetchMail;
  h.messages = [message("greenhouse")];
  await h.poll();
  await until(() => row.mailStage === "mail-filled");
  assert.equal(h.writes.length, 1);
});

test("a finished Workday application ignores cached post-submit mail waits", async (t) => {
  const h = fixture(t);
  await gmailSettings("connect");
  const row = h.add(1, "workday");
  const url = base + "/Careers?Job_Application_ID=fixture";
  h.tabs.get(1).url = url;
  Object.assign(row, {
    url,
    documentUrl: url,
    run: "",
    postSubmitAuth: true,
  });
  h.local["jobsApplicationRun:1"].state = "finished";
  h.messages = [message("workday")];
  assert.equal(await h.poll(), false);
  assert.equal(h.session.jobsGmailUsed, undefined);
  assert.deepEqual(h.advances, []);
  assert.deepEqual(h.created, []);
  assert.equal(row.mailStage, "");
});

test("closed, resent, paused and changed profile cannot inherit a pending read", async (t) => {
  const h = fixture(t);
  await gmailSettings("connect");
  h.messages = Object.keys(samples).map((k) => message(k));
  for (const stale of [
    () => h.tabs.delete(2),
    () => h.status(2).mailSince++,
    () => (h.local["jobsApplicationRun:2"].state = "paused"),
    () => (h.session.profile_2.id = "other"),
    () => gmailSettings("disconnect"),
  ]) {
    h.add(2, "greenhouse");
    h.messages = [message("greenhouse", { id: "fresh" + h.calls.length })];
    const gate = Promise.withResolvers();
    h.gate = gate.promise;
    const before = h.calls.length,
      read = h.poll();
    await until(() => h.calls.length > before);
    await stale();
    gate.resolve();
    await read;
    await pause();
    assert.equal(h.writes.length, 0);
  }
  assert.equal(h.cleared, 1);
  assert.deepEqual(await gmailSettings("read"), {});
});
test("only the extension panel can request interactive authorization", async (t) => {
  const h = fixture(t);
  initializeGmail();
  const listener = h.listeners[0],
    msg = { type: "jobs:gmail", action: "connect" };
  assert.equal(
    listener(msg, { id: "jobs", tab: { id: 1 }, url: greenhouse }, () =>
      assert.fail(),
    ),
    undefined,
  );
  assert.equal(
    listener(
      msg,
      { id: "other", url: h.chrome.runtime.getURL("popup.html") },
      () => assert.fail(),
    ),
    undefined,
  );
  assert.equal(h.prompts.length, 0);
  const result = await new Promise((reply) =>
    listener(
      msg,
      { id: "jobs", url: h.chrome.runtime.getURL("popup.html") },
      reply,
    ),
  );
  assert.equal(result.address, "a***@example.test");
  await pause();
});

async function registration(h, at, manual = false) {
  const { memoryFixture } = await import("./helpers/account-memory.mjs");
  const f = memoryFixture();
  f.sender.url = base + "/Careers/job/City/Role_R1/apply/applyManually";
  f.current.applicationId = "run-1";
  f.current.email = address;
  if (manual) {
    assert(
      (
        await f.act("submitted", {
          kind: "create-account",
          mode: "default",
          at,
        })
      ).ok,
    );
  } else {
    const claim = await f.claim("register");
    assert(claim.ok);
    assert(
      (
        await f.act("pressed", {
          automatic: "register",
          revision: claim.revision,
          flowRevision: claim.flow.revision,
          at,
        })
      ).ok,
    );
  }
  Object.assign(h.local, await f.session.get(null));
}

test("Workday resend supersedes registration even after a document and worker restart", async (t) => {
  const h = fixture(t);
  await gmailSettings("connect");
  const now = Date.now();
  await registration(h, now - 60000, true);
  const row = h.add(1, "workday");
  row.mailSince = row.mailResentAt = now - 20000;
  h.messages = [message("workday", { date: now - 59900 })];
  await h.poll();
  assert.equal(h.created.length, 0);
  const next = h.add(1, "workday");
  next.documentId = "replacement";
  h.messages.push(message("workday", { id: "resent", date: now - 19000 }));
  await gmailMonitor()();
  await until(() => next.mailStage === "mail-opened");
  assert.equal(h.created.length, 1);
});

for (const change of ["none", "settings", "profile", "pause"]) {
  test(
    "Greenhouse rechecks the application after writing the code: " + change,
    async (t) => {
      const h = fixture(t);
      h.local.settings = { autofillSettings: { autoSubmit: true } };
      const row = h.add(1, "greenhouse");
      const send = h.chrome.tabs.sendMessage;
      h.chrome.tabs.sendMessage = async (id, message, target) => {
        const reply = await send(id, message, target);
        if (message.action === "fill-verification") {
          if (change === "settings")
            h.local.settings.autofillSettings.autoSubmit = false;
          if (change === "profile") h.session.profile_1.id = "other";
          if (change === "pause")
            h.local["jobsApplicationRun:1"].state = "paused";
        }
        return reply;
      };
      await gmailSettings("connect");
      h.messages = [message("greenhouse")];
      await h.poll();
      await until(() => row.mailStage === "mail-filled");
      assert.equal(h.writes.length, 1);
      assert.deepEqual(h.advances, change === "none" ? [1] : []);
    },
  );
}

test("a delayed Gmail index is reconciled even without a new history event", async (t) => {
  const h = fixture(t);
  await gmailSettings("connect");
  const start = Date.now();
  let now = start;
  t.mock.method(Date, "now", () => now);
  await registration(h, start - 45000);
  const row = h.add(1, "workday");
  await h.poll();
  h.messages = [message("workday", { date: start - 44000 })];
  now += 31000;
  await h.poll();
  assert.equal(h.calls.length, 2);
  await until(() => row.mailStage === "mail-opened");
});
