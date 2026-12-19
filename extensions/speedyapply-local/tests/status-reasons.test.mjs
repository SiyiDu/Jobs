import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { JSDOM } from "jsdom";
import { readModule } from "./helpers/module-source.mjs";
import { statusText, statusGroup } from "../src/custom/status-catalog.js";
import {
  completionIssueLabel,
  completionIssues,
  readCompletionIssues,
  unansweredReasons,
} from "../src/custom/completion-issues.js";
import {
  failureCause,
  holdStatus,
} from "../src/custom/automatic-field-policy.js";
import { JobsFieldOutcomeVocabulary } from "../src/custom/field-outcome-vocabulary.js";

const source = (path) =>
  fs.readFile(new URL("../" + path, import.meta.url), "utf8");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("every status sentence says the situation and the person's action, plainly", async () => {
  const catalog = await source("src/custom/status-catalog.js");
  const sentences = [...catalog.matchAll(/"([^"\n]*[一-鿿][^"\n]*)"/g)].map(
    (match) => match[1],
  );
  assert(sentences.length > 100);
  for (const sentence of sentences) {
    assert(!/[（）()]/.test(sentence), sentence);
    assert(!/(?<!申)请|将|尚未|仍/.test(sentence), sentence);
    assert(sentence.split("，").length <= 2, sentence);
  }
});

test("a status names the reason its reporter gave; an unlisted reason keeps the general sentence", () => {
  const general = statusText("plugin-error");
  assert.equal(
    statusText("plugin-error", "ai_unavailable"),
    "AI 服务没回应，点「准备本页回答」",
  );
  assert.equal(statusText("plugin-error", "not_a_reason"), general);
  // An error outside the list is shown in its own words.
  assert.equal(
    statusText("plugin-error", "", "Unexpected state"),
    "Unexpected state",
  );
  assert.equal(
    statusText("site-error", "", "Unexpected state"),
    statusText("site-error"),
  );
  // The same outage on a page that still lists its questions.
  assert.equal(
    statusText("complete-required", "ai_unavailable"),
    statusText("plugin-error", "ai_unavailable"),
  );
  // One attachment status on every platform; a filled registration is ready.
  assert.equal(
    statusText("resume-upload-timeout"),
    statusText("resume-save-unconfirmed"),
  );
  assert.equal(statusGroup("resume-upload-timeout"), "attention");
  assert.equal(statusGroup("create-account"), "ready");
  assert.equal(statusGroup("registration-incomplete"), "attention");
  assert.equal(statusGroup("registering"), "working");
  assert.equal(statusText("sign-in-tried"), "");
});

test("each Profile refusal the plugin raises is shown as its own situation", async () => {
  const thrown = {
    "src/custom/tab-profiles.js": {
      "无法获取最新 Profile，已暂停填写；请检查连接后重试": "unreachable",
      "岗位匹配暂不可用，未选择默认 Profile，请稍后重试": "lookup",
      "本页 Profile 已删除或不可用，请重新选择资料": "deleted",
      "未找到岗位对应的 Profile，请选择资料后再填写": "unmatched",
      "恢复的申请页有多个资料身份，请在本页确认 Profile 后再填写": "unmatched",
      "本页资料尚未核对最新版本，请重新开始填写": "changed",
      "Profile 已更新，已停止使用旧答案；已填内容保留，请重新开始填写":
        "changed",
    },
    "src/custom/sync-requests.js": {
      "个人资料连接已过期，请打开 jobs 网站恢复连接": "disconnected",
      "请打开 jobs 网站，连接个人资料同步": "disconnected",
      "个人资料连接已改变，请重新开始": "disconnected",
      "本页 Profile 版本不可用，请重新开始填写": "changed",
    },
    "src/custom/control-content.js": { "本页 Profile 已改变": "changed" },
    "source/content/shared/profiles.js": { "请选择本页 Profile": "unmatched" },
  };
  for (const [file, messages] of Object.entries(thrown)) {
    const text = await source(file);
    for (const [message, reason] of Object.entries(messages)) {
      assert(text.includes(message), `${file} still raises: ${message}`);
      assert.deepEqual(
        failureCause("profile-unavailable", Error(message)),
        { reason },
        message,
      );
      assert.notEqual(
        statusText("profile-unavailable", reason),
        statusText("profile-unavailable"),
      );
    }
  }
  assert.equal(
    failureCause("profile-unavailable", Error("本页 Profile 不可用")),
    undefined,
  );
});

test("a failed step reports why: the AI outage, its own reason, or its own words", () => {
  assert.deepEqual(
    failureCause(
      "complete-required",
      Object.assign(Error("request failed"), { answerRequestFailed: true }),
    ),
    { reason: "ai_unavailable" },
  );
  // A Profile refusal during the answer request is a Profile failure.
  assert.deepEqual(
    failureCause(
      "profile-unavailable",
      Object.assign(Error("本页 Profile 已改变"), {
        answerRequestFailed: true,
      }),
    ),
    { reason: "changed" },
  );
  assert.deepEqual(
    failureCause(
      "plugin-error",
      Object.assign(Error("页面尚未就绪"), { reason: "not_ready" }),
    ),
    { reason: "not_ready" },
  );
  assert.deepEqual(failureCause("plugin-error", Error("Unexpected state")), {
    detail: "Unexpected state",
  });
  assert.equal(
    failureCause("site-error", Error("Unexpected state")),
    undefined,
  );
});

test("a platform step that stops itself is shown as what it stopped on", async () => {
  // Every stop a step names in the plugin's source, with its status.
  const attachment = { phase: "resume-save-unconfirmed", cause: undefined };
  const stops = {
    resume_upload_unconfirmed: attachment,
    "Resume upload not confirmed": attachment,
    "Attachment upload interrupted": attachment,
    "Attachment upload not confirmed": attachment,
    "Attachment save not confirmed": attachment,
    "Attachment upload failed": {
      phase: "resume-save-unconfirmed",
      cause: { reason: "upload_failed" },
    },
    "Review the resume attachment": {
      phase: "plugin-error",
      cause: { reason: "resume_review" },
    },
    "Review existing history rows": {
      phase: "plugin-error",
      cause: { reason: "history_review" },
    },
    "Review existing history sections": {
      phase: "plugin-error",
      cause: { reason: "history_review" },
    },
    "Review the Dayforce history section": {
      phase: "plugin-error",
      cause: { reason: "history_review" },
    },
    oracle_history_pending: {
      phase: "plugin-error",
      cause: { reason: "history_pending" },
    },
  };
  const files = await Promise.all(
    [
      "source/content/shared/greenhouse-hosted-form.js",
      "source/content/shared/history-rows.js",
      "source/content/adapters/dayforce.js",
      "source/content/adapters/successfactors.js",
      "source/content/adapters/oracle.js",
      "src/custom/upload-completion.js",
      "src/custom/ashby-saved-controls.js",
    ].map(source),
  );
  for (const [hold, status] of Object.entries(stops)) {
    assert(
      files.some((text) => text.includes(`"${hold}"`)),
      `a step still names: ${hold}`,
    );
    assert.deepEqual(holdStatus({ hold }), status, hold);
    assert.notEqual(
      statusText(status.phase, status.cause?.reason),
      statusText("plugin-error"),
      hold,
    );
  }
  // Sections name themselves, then how they stopped.
  for (const [hold, reason] of [
    ["Education entry is still being edited", "history_pending"],
    ["Experience entry was not saved", "history_pending"],
    ["Education editor did not open", "section_stopped"],
    ["Experience filling stopped", "section_stopped"],
    ["Education entry could not be added", "section_stopped"],
  ])
    assert.deepEqual(holdStatus({ hold }).cause, { reason }, hold);
  // A step's own phase and its manual review are kept.
  assert.equal(
    holdStatus({ hold: "Review existing history rows", manualReview: true })
      .phase,
    "complete-manually",
  );
  assert.equal(
    holdStatus({ hold: "resume_upload_unconfirmed", manualReview: true }).phase,
    "resume-save-unconfirmed",
  );
  assert.deepEqual(holdStatus({ hold: "Something new" }), {
    phase: "plugin-error",
    cause: undefined,
  });
});

test("an unanswered required question shows why it was left", async () => {
  // The closed vocabulary: every reason is grouped, or is not about an
  // unanswered required question.
  const outside = ["optional_skipped", "out_of_scope", "other"];
  assert.deepEqual(
    [...Object.keys(unansweredReasons), ...outside].sort(),
    [...JobsFieldOutcomeVocabulary.reasons].sort(),
  );
  // The specific reason is the diagnostics page's own wording.
  const diagnostics = await source("src/custom/diagnostics-ui.js");
  for (const [code, label] of Object.entries(unansweredReasons))
    assert(
      diagnostics.includes(`${code}: "${label.split("：")[1]}"`),
      `${code} is worded as on the diagnostics page`,
    );
  assert.equal(
    completionIssueLabel({ reason: "required-empty", why: "ai_unavailable" }),
    "AI 没回应，可重试：AI 暂不可用",
  );
  assert.equal(
    completionIssueLabel({ reason: "required-empty", why: "missing_fact" }),
    "需要你答：资料缺少所需事实",
  );
  assert.equal(completionIssueLabel({ reason: "required-empty" }), "必填未答");
  assert.equal(
    completionIssueLabel({ reason: "required-empty", why: "optional_skipped" }),
    "必填未答",
  );
  assert.equal(
    completionIssueLabel({ reason: "invalid", why: "ai_unavailable" }),
    "网页校验没过",
  );

  const nodes = { a: {}, b: {}, c: {} };
  const rows = [
    {
      node: nodes.a,
      public: { id: "a", question: "Why us?", completion: "required-empty" },
    },
    {
      node: nodes.b,
      public: { id: "b", question: "Phone", completion: "invalid" },
    },
    {
      node: nodes.c,
      public: { id: "c", question: "City", completion: "required-empty" },
    },
  ];
  const issues = completionIssues(
    rows,
    () => true,
    (node) =>
      node === nodes.c ? { state: "open" } : { reason: "ai_unavailable" },
  );
  assert.deepEqual(issues, [
    {
      fieldId: "a",
      question: "Why us?",
      reason: "required-empty",
      why: "ai_unavailable",
    },
    { fieldId: "b", question: "Phone", reason: "invalid" },
    { fieldId: "c", question: "City", reason: "required-empty" },
  ]);
  // The reason crosses to the side panel and the console; anything else is dropped.
  assert.deepEqual(
    readCompletionIssues([...issues, { ...issues[2], why: "<script>" }]).map(
      (issue) => issue.why,
    ),
    ["ai_unavailable", undefined, undefined, undefined],
  );
});

test("the page shell keeps a status's reason until the plugin works again", async (t) => {
  const shell = await readModule(
    new URL("../source/content/shell.js", import.meta.url),
    "utf8",
  );
  const w = new JSDOM("<body/>", {
    url: "https://fixture.wd5.myworkdayjobs.com/en-US/Careers/job/City/Engineer_R123",
    runScripts: "outside-only",
  }).window;
  t.after(() => w.close());
  const sent = [];
  w.chrome = {
    runtime: {
      id: "fixture",
      sendMessage: async (message) => {
        sent.push(message);
      },
      onMessage: { addListener() {}, removeListener() {} },
    },
  };
  w.eval(shell);
  const present = w.statusPresenter({ onInvalidated() {} });
  const shown = async (phase, options) => {
    const before = sent.length;
    present(phase, options);
    for (let turn = 0; turn < 100 && sent.length === before; turn++)
      await tick();
    const status = sent
      .filter((message) => message.type === "jobs:panel-status")
      .at(-1);
    assert.equal(status.phase, phase);
    return status.text;
  };
  const outage = "AI 服务没回应，点「准备本页回答」";
  assert.equal(
    await shown("plugin-error", { reason: "ai_unavailable" }),
    outage,
  );
  // The page watcher reports the form, then the owner its kept failure.
  assert.equal(await shown("form-error"), statusText("form-error"));
  assert.equal(await shown("plugin-error"), outage);
  // A new attempt: the earlier reason no longer describes the page.
  await shown("in-progress");
  assert.equal(await shown("plugin-error"), statusText("plugin-error"));
  assert.equal(
    await shown("plugin-error", { detail: "Unexpected state" }),
    "Unexpected state",
  );
  assert.equal(
    await shown("sign-in-yours", { reason: "defaults_changed" }),
    "默认账号改过，在网页登录",
  );
  // Listed questions are counted, unless the reporter named another cause.
  w.JobsPageSession = {
    blockers: () => [
      { fieldId: "a", question: "Why us?", reason: "required-empty" },
      { fieldId: "b", question: "Phone", reason: "required-empty" },
    ],
  };
  await shown("in-progress");
  assert.equal(await shown("complete-required"), "还有 2 题要你补");
  assert.equal(
    await shown("complete-required", { reason: "ai_unavailable" }),
    outage,
  );
  assert.equal(await shown("review-unconfirmed"), "有 2 题没写进网页，手动填");
  assert.equal(
    await shown("complete-manually", { reason: "review_incomplete" }),
    "有 2 题没写进网页，手动填",
  );
});
