import { canReadAccount } from "../../source/account-access.js";
import { applicationSender } from "./application-sender.js";
import { icimsFormJobUrl } from "./public-job-url.js";
import { oracleAnswerPosting } from "./oracle-site.js";
import { stableStringify } from "./stable-value.js";
import {
  ANSWER_PROTOCOL,
  UNREVIEWED_ANSWER_PROTOCOL,
  bindAnswerEvidence,
} from "./answer-proof.js";
import { JobsTabProfiles } from "./tab-profiles.js";
import { JobsPrivateSession } from "./private-session.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsProfileAnswers } from "./profile-answers.js";
import { JobsSync } from "./sync.js";
export var JobsAnswerContext;
let initialized = false;
export function initializeAutomaticBackground() {
  if (initialized) return;
  initialized = true;
  (() => {
    const requests = new Map();
    // Re-resolving the same posting can change timestamp and selectionSource.
    // Neither is an input to an answer. Facts, version and attachment are.
    const answerProfile = (value) =>
      stableStringify([
        value?.id,
        value?.lastSync,
        value?.profile,
        value?.resumeRef,
      ]);
    async function context(sender, { postingDetails = false } = {}) {
      const epoch = JobsPrivateSession.epoch;
      sender = await applicationSender(sender);
      if (!sender) throw Error("申请页面已变化，请重新开始");
      const bound = await JobsTabProfiles.verify(sender);
      if (!bound) throw Error("本页 Profile 不可用");
      const snapshot = answerProfile(bound),
        frameId = sender.frameId || 0,
        tab = await chrome.tabs.get(sender.tab.id);
      if (frameId > 0 && !sender.documentId)
        throw Error("申请文档已变化，请重新开始");
      // Chrome's exact document target, plus its active adapter, is the identity
      // authority. Its live location is the page URL: a single-page ATS (Ashby
      // Overview -> Application) changes location without a new document, while
      // sender.url keeps the URL that document was created with. This read-only
      // check does not register a frame or enable any writes.
      async function documentUrl() {
        if (!sender.documentId) return sender.url || tab.url;
        let timer, answer;
        try {
          answer = await Promise.race([
            chrome.tabs.sendMessage(
              sender.tab.id,
              { type: "jobs:document-check" },
              { documentId: sender.documentId },
            ),
            new Promise((_, reject) => {
              timer = setTimeout(
                () => reject(Error("申请文档未响应，请检查当前页面")),
                2500,
              );
            }),
          ]);
        } catch (error) {
          throw Error(
            /未响应/.test(error.message)
              ? error.message
              : "申请文档已变化，请重新开始",
          );
        } finally {
          clearTimeout(timer);
        }
        if (answer?.active !== true || !/^https?:\/\//.test(answer.url || ""))
          throw Error("申请文档已变化，请重新开始");
        return answer.url;
      }
      const url = await documentUrl();
      if (frameId === 0 && url !== tab.url)
        throw Error("申请页面已变化，请重新开始");
      const current = async () => {
        const live = await chrome.tabs.get(sender.tab.id);
        if (live.url !== tab.url) throw Error("等待 AI 时申请页面已变化");
        if (sender.documentId && (await documentUrl()) !== url)
          throw Error("申请文档已变化，请重新开始");
        JobsPrivateSession.assertCurrent(epoch);
      };
      const cached =
        /** @type {{appUrl:string,title:string,description:string}|undefined} */ (
          (await chrome.storage.session.get("job_" + sender.tab.id))[
            "job_" + sender.tab.id
          ]
        );
      const matched =
        cached?.appUrl &&
        (JobsJobMatch.same(cached.appUrl, url) ||
          (frameId > 0 && JobsJobMatch.same(cached.appUrl, tab.url)))
          ? cached
          : null;
      const posting = postingDetails ? await oracleAnswerPosting(url) : null;
      if (posting) await current();
      JobsPrivateSession.assertCurrent(epoch);
      return {
        bound,
        job: posting
          ? { ...matched, ...posting, title: posting.title || matched?.title }
          : matched,
        // The nested IForm has no posting ID. Use its portal for the checklist
        // and answer requests; current() still verifies the exact form URL.
        url: icimsFormJobUrl({ ...sender, url, tab }) || url,
        async verify() {
          JobsPrivateSession.assertCurrent(epoch);
          const after = await JobsTabProfiles.verify(sender);
          if (answerProfile(after) !== snapshot)
            throw Error("等待 Luna 时本页 Profile 已改变");
          await current();
        },
      };
    }
    JobsAnswerContext = Object.freeze({ create: context });
    // Question types read only the employer's question, so they need a page of
    // this extension but no bound Profile.
    function questionTypes(message, sender, reply) {
      const run = async () => {
        if (sender.id !== chrome.runtime.id || !sender.tab?.id)
          throw Error("Application tab required");
        if (
          !Array.isArray(message.fields) ||
          !message.fields.length ||
          message.fields.length > 100
        )
          throw Error("Question fields required");
        return JobsSync.recognizeQuestions(
          message.fields.map(
            ({ fieldId, question, description, section, type, options }) => ({
              fieldId,
              question,
              description,
              section,
              type,
              options,
            }),
          ),
        );
      };
      run().then(
        (data) => reply({ data }),
        (error) =>
          reply({ error: String(error.message || error).slice(0, 300) }),
      );
      return true;
    }
    chrome.runtime.onMessage.addListener((message, sender, reply) => {
      if (message?.type === "jobs:question-types")
        return questionTypes(message, sender, reply);
      if (
        !["jobs:auto-answers", "jobs:account-consents"].includes(message?.type)
      )
        return;
      const accountConsent = message.type === "jobs:account-consents";
      let failure = "context_changed",
        completed;
      const run = async () => {
        if (sender.id !== chrome.runtime.id || !sender.tab?.id)
          throw Error("Application tab required");
        sender = await applicationSender(sender);
        if (!sender) throw Error("Active application frame required");
        if (sender.frameId > 0) {
          // context() verifies the exact document and active ATS adapter even
          // when an iframe's observation registration has not arrived yet.
          if (!sender.documentId || new URL(sender.url).protocol !== "https:")
            throw Error("Active application frame required");
        }
        if (
          accountConsent &&
          (!canReadAccount(sender) ||
            !Array.isArray(message.fields) ||
            !message.fields.length ||
            message.fields.length > 16 ||
            message.fields.some(
              (field) => !["checkbox", "custom-checkbox"].includes(field.type),
            ))
        )
          throw Error("Account consent fields required");
        if (requests.has(sender.tab.id)) throw Error("本页已有 Luna 请求");
        requests.set(sender.tab.id, true);
        try {
          const operation = await context(sender, {
              postingDetails: !accountConsent,
            }),
            { bound, job } = operation;
          if (
            !bound ||
            (!accountConsent &&
              JobsProfileAnswers.signature(bound.profile) !==
                message.profileStamp)
          )
            throw Error("本页 Profile 已改变");
          // Account consent shares the Profile/default preferences and endpoint,
          // without sending account inputs or a Profile to the content script.
          const fields = accountConsent
            ? message.fields.map(
                ({
                  fieldId,
                  question,
                  type,
                  required,
                  description,
                  section,
                  options,
                }) => ({
                  fieldId,
                  question,
                  type,
                  required,
                  description,
                  section,
                  options,
                }),
              )
            : message.fields;
          failure = "ai_unavailable";
          const result = await JobsSync.generateAnswer({
            answerProtocol: accountConsent
              ? UNREVIEWED_ANSWER_PROTOCOL
              : ANSWER_PROTOCOL,
            profileId: bound.id,
            profileVersion: bound.lastSync,
            jobUrl: job?.appUrl || operation.url,
            jobCountry:
              JobsProfileAnswers.scope?.([
                ...(fields || []),
                ...(accountConsent ? [] : message.formContext || []),
              ]) || "",
            fields,
            formContext: accountConsent ? undefined : message.formContext,
            formDocument: accountConsent ? undefined : message.formDocument,
            // Calendar facts come from the extension, not page text or the model.
            additionalContext: JSON.stringify({
              currentLocalDate: JobsProfileAnswers.today(),
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              dateAnswerFormat: "YYYY-MM-DD",
            }),
            jobTitle: String(
              job?.title || (accountConsent ? "" : message.jobTitle) || "",
            ).slice(0, 500),
            jobDescription: String(job?.description || "").slice(0, 18000),
          });
          completed = result;
          failure = "context_changed";
          await operation.verify();
          failure = "answer_invalid";
          const answers = result?.answers?.map((answer) => {
            const field = fields.find(
              (field) => field.fieldId === answer.fieldId,
            );
            return field
              ? bindAnswerEvidence(answer, field, bound)
              : { ...answer, requestBinding: null };
          });
          return {
            ...result,
            answers,
            profileId: bound.id,
            profileVersion: bound.lastSync,
          };
        } finally {
          requests.delete(sender.tab.id);
        }
      };
      run().then(
        (data) => reply({ data }),
        (error) => {
          const message = String(error.message || error).slice(0, 600);
          if (failure === "ai_unavailable") {
            if (/Profile|个人资料连接|连接已改变/.test(message))
              failure = "context_changed";
            else if (["TimeoutError", "TypeError"].includes(error.name))
              failure = "transport";
          }
          reply({
            error: message,
            answerFailure: error.answerFailure || failure,
            answerUsage: completed?.answerUsage || error.answerUsage,
            answerTimings: completed?.answerTimings || error.answerTimings,
          });
        },
      );
      return true;
    });
  })();
}
