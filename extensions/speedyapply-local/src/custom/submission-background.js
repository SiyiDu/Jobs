import { permitsSubmit } from "./operator-state.js";
import { readOperator } from "./operator-background.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsTabProfiles } from "./tab-profiles.js";
import { JobsSync } from "./sync.js";
import { JobsRequests } from "./sync-requests.js";
import { JobsPrivateSession } from "./private-session.js";
import { applicationSender } from "./application-sender.js";
import { workdaySubmitDocument } from "./tab-submissions.js";
let initialized = false;
export function initializeSubmissionBackground() {
  if (initialized) return;
  initialized = true;
  const KEY = "jobsSubmissionGuardsV1";
  // Keep each posting's attempts and validation in arrival order. Only the
  // journal read-modify-write is shared across otherwise independent checks.
  const pending = new Map();
  function serial(key, work) {
    const task = (pending.get(key) || Promise.resolve()).then(work, work);
    pending.set(key, task);
    return task.finally(() => {
      if (pending.get(key) === task) pending.delete(key);
    });
  }
  const read = async () => (await chrome.storage.local.get(KEY))[KEY] || {};
  const duplicate = (message, confirmed = false) =>
    Object.assign(Error(message), {
      code: confirmed ? "submission_confirmed" : "submission_pending",
    });
  const protectedJob = () =>
    duplicate("此岗位已有提交保护记录，结果待核实，不能再次自动提交");
  const checkDocument = (sender) =>
    chrome.tabs.sendMessage(
      sender.tab.id,
      { type: "jobs:document-check" },
      { documentId: sender.documentId },
    );
  // History API transitions (Ashby moving /company/job to /org-id/job)
  // keep sender.url at the URL the document was created with. Only the exact
  // sending document can report the live location it claims.
  async function sameDocumentUrl(sender, url) {
    if (JobsJobMatch.same(sender.url, url)) return true;
    const live = await checkDocument(sender).catch(() => null);
    return JobsJobMatch.same(live?.url, url);
  }
  async function handle(message, sender, key, epoch) {
    JobsPrivateSession.assertCurrent(epoch);
    sender = await applicationSender(sender);
    if (!sender?.documentId || !sender.url.startsWith("https://"))
      throw Error("Application document required");
    if (!key || !(await sameDocumentUrl(sender, message.url)))
      throw Error("Application identity unavailable");
    const state = await read(),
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
    const persist = (row, match = undefined) =>
      serial(KEY, async () => {
        const latest = await read();
        JobsPrivateSession.assertCurrent(epoch);
        if (match) {
          // Validate the initiating epoch after all remote checks, while
          // this request owns the journal. Never infer it from a new owner.
          const owner = await readOperator(sender.tab.id);
          if (!permitsSubmit(owner, message.actorEpoch, message.commandEpoch))
            throw Object.assign(Error("请由本人在网页确认提交"), {
              code:
                owner.epoch === message.actorEpoch
                  ? "operator_blocked"
                  : "operator_changed",
            });
          JobsPrivateSession.assertCurrent(epoch);
          // Another posting can have committed under a server-verified alias
          // while this tab was waiting. A manual click has already happened.
          const identities = JobsJobMatch.verifiedKeys(
            key,
            match.identity_job_keys,
          );
          if (
            JobsJobMatch.storedKeys(latest, identities).length ||
            Object.values(latest).some((guard) =>
              guard.aliases?.some((alias) => identities.includes(alias)),
            )
          )
            throw protectedJob();
          // Future responses may cover only a subset of verified posting keys.
          if (identities.length > 1)
            row.aliases = identities.filter((id) => id !== key);
          if (match.application?.submitted)
            throw duplicate(
              "此岗位已有提交记录，不能重复自动提交",
              match.application.confirmed,
            );
        }
        latest[storageKey] = child
          ? {
              ...root,
              observed: { ...root.observed, [sender.documentId]: row },
            }
          : row;
        await chrome.storage.local.set({ [KEY]: latest });
        JobsPrivateSession.assertCurrent(epoch);
      });
    if (message.type === "jobs:submission-prepare" || (observed && !old)) {
      if (!observed && root) throw protectedJob();
      if (observed && message.validationError)
        throw Error("No executed submission attempt");
      const live = await checkDocument(sender);
      if (!live?.active || !JobsJobMatch.same(live.url, message.url))
        throw Error("Application document changed");
      const match = observed
        ? null
        : await JobsRequests.resolveJob(live.url, undefined, { fresh: true });
      if (!observed && !["matched", "unmatched"].includes(match?.state))
        throw Error("无法核对既有投递记录，暂不提交");
      const bound = await JobsTabProfiles.verify(sender);
      if (!observed) {
        if (!bound?.id) throw Error("Submission Profile changed");
        const current = await checkDocument(sender);
        if (!current?.active || !JobsJobMatch.same(current.url, message.url))
          throw Error("Application document changed");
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
      await persist(row, match);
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
        workdayDocument: rejected
          ? undefined
          : workdaySubmitDocument(sender, message.url),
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
    const key = JobsJobMatch.key(message.url);
    const epoch = JobsPrivateSession.epoch;
    const task = serial(key, () => handle(message, sender, key, epoch));
    task.then(
      (data) => reply({ data }),
      (error) => reply({ error: error.message, code: error.code }),
    );
    return true;
  });
}
