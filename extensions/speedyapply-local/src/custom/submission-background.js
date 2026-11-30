import { JobsJobMatch } from "./job-match.js";
import { JobsTabProfiles } from "./tab-profiles.js";
import { JobsSync } from "./sync.js";
import { JobsPrivateSession } from "./private-session.js";
import { applicationSender } from "./application-sender.js";
let initialized = false;
export function initializeSubmissionBackground() {
  if (initialized) return;
  initialized = true;
  (() => {
    const KEY = "jobsSubmissionGuardsV1";
    let serial = Promise.resolve();
    // History API transitions (Ashby moving /company/job to /org-id/job)
    // keep sender.url at the URL the document was created with. Only the exact
    // sending document can report the live location it claims.
    async function sameDocumentUrl(sender, url) {
      if (JobsJobMatch.same(sender.url, url)) return true;
      const live = await chrome.tabs
        .sendMessage(
          sender.tab.id,
          { type: "jobs:document-check" },
          { documentId: sender.documentId },
        )
        .catch(() => null);
      return JobsJobMatch.same(live?.url, url);
    }
    async function handle(message, sender) {
      const epoch = JobsPrivateSession.epoch;
      sender = await applicationSender(sender);
      if (!sender?.documentId || !sender.url.startsWith("https://"))
        throw Error("Application document required");
      const key = JobsJobMatch.key(message.url);
      if (!key || !(await sameDocumentUrl(sender, message.url)))
        throw Error("Application identity unavailable");
      const state = (await chrome.storage.local.get(KEY))[KEY] || {},
        observed = message.type === "jobs:submission-observed",
        storageKey =
          JobsJobMatch.storedKeys(state, [key]).find(
            (k) =>
              state[k].documentId === sender.documentId ||
              state[k].observed?.[sender.documentId],
          ) ?? key,
        root = state[storageKey],
        child = !!root && root.documentId !== sender.documentId;
      let old = child ? root.observed?.[sender.documentId] : root;
      const persist = async (row) => {
        // A later manual click has its own document/Profile identity. Keep the
        // original automatic guard intact so it can never authorize a retry.
        state[storageKey] = child
          ? {
              ...root,
              observed: { ...root.observed, [sender.documentId]: row },
            }
          : row;
        await chrome.storage.local.set({ [KEY]: state });
      };
      if (message.type === "jobs:submission-prepare" || (observed && !old)) {
        if (!observed && root)
          throw Object.assign(
            Error("此岗位已有提交保护记录，结果待核实，不能再次自动提交"),
            { code: "submission_pending" },
          );
        if (observed && message.validationError)
          throw Error("No executed submission attempt");
        const live = await chrome.tabs.sendMessage(
          sender.tab.id,
          { type: "jobs:document-check" },
          { documentId: sender.documentId },
        );
        if (!live?.active || !JobsJobMatch.same(live.url, message.url))
          throw Error("Application document changed");
        const bound = await JobsTabProfiles.verify(sender);
        if (!observed) {
          const application = await JobsSync.resolveJob(live.url, undefined, {
            fresh: true,
          });
          if (!application) throw Error("无法核对既有投递记录，暂不提交");
          // Only the fresh service response can relate existing raw-key journals.
          // An observed manual click already happened; retain its attempt evidence.
          if (
            application.removal?.removed ||
            (await JobsSync.removalPending(
              live.url,
              application.identity_job_keys,
            ))
          )
            throw Error("岗位已停止并请求移除，暂不提交");
          const identities = application.identity_job_keys ?? [key];
          if (JobsJobMatch.storedKeys(state, identities).length)
            throw Object.assign(
              Error("此岗位已有提交保护记录，结果待核实，不能再次自动提交"),
              { code: "submission_pending" },
            );
          if (application.application?.submitted)
            throw Object.assign(Error("此岗位已有提交记录，不能重复自动提交"), {
              code: application.application.confirmed
                ? "submission_confirmed"
                : "submission_pending",
            });
        }
        JobsPrivateSession.assertCurrent(epoch);
        const row = {
          id: crypto.randomUUID(),
          state: "prepared",
          at: Date.now(),
          tabId: sender.tab.id,
          documentId: sender.documentId,
          profileId: bound?.id,
          profileName: bound?.profileName,
          profileVersion: bound?.lastSync,
          resumeName: bound?.profile?.resumeData?.fileName,
          resumeSha256: bound?.resumeRef,
        };
        await persist(row);
        if (!observed) return { id: row.id };
        old = row;
      }
      if (
        !old ||
        ((!observed || message.id !== undefined) && old.id !== message.id) ||
        old.documentId !== sender.documentId
      )
        throw Error("Submission guard changed");
      const rejected =
        message.type === "jobs:submission-validation-error" ||
        (observed && message.validationError === true);
      if (rejected && old.state === "prepared")
        throw Error("No executed submission attempt");
      if (
        (rejected && old.state === "validation_error") ||
        (!rejected && old.state !== "prepared")
      )
        return { ok: true, id: old.id };
      JobsPrivateSession.assertCurrent(epoch);
      const bound = await JobsTabProfiles.verify(sender);
      JobsPrivateSession.assertCurrent(epoch);
      if (!old.profileId || bound?.id !== old.profileId)
        throw Error("Submission Profile changed");
      await JobsSync.record(
        {
          status: "applied",
          jobLink: message.url,
          jobTitle: sender.tab.title || "Application",
          date: new Date().toISOString(),
          profileName: old.profileName,
        },
        {
          url: sender.url,
          tabId: sender.tab.id,
          proof: rejected ? "submit_validation_error" : "submit_attempt",
          eventId: old.id + (rejected ? "-validation" : ""),
          profileId: old.profileId,
          profileVersion: old.profileVersion,
          resumeName: old.resumeName,
          resumeSha256: old.resumeSha256,
        },
      );
      await persist({
        ...old,
        state: rejected ? "validation_error" : "attempted",
        attemptedAt: old.attemptedAt || Date.now(),
      });
      return { ok: true, id: old.id };
    }
    chrome.runtime.onMessage.addListener((message, sender, reply) => {
      if (
        ![
          "jobs:submission-prepare",
          "jobs:submission-attempted",
          "jobs:submission-validation-error",
          "jobs:submission-observed",
        ].includes(message?.type)
      )
        return;
      const task = serial.then(() => handle(message, sender));
      serial = task.then(
        () => {},
        () => {},
      );
      task.then(
        (data) => reply({ data }),
        (error) => reply({ error: error.message, code: error.code }),
      );
      return true;
    });
  })();
}
