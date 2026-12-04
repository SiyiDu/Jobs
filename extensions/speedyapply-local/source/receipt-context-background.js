import {
  avatureCareerApplyLink,
  avatureCareerPosting,
  receiptPosting,
  receiptSite,
} from "../src/custom/receipt-sites.js";
import { publicJobUrl } from "../src/custom/public-job-url.js";
import { JobsPrivateSession } from "../src/custom/private-session.js";
import {
  rememberSubmitAttempt,
  forgetSubmitAttempt,
} from "../src/custom/tab-submissions.js";

import {
  receiptContext,
  receiptContextKey as key,
} from "../src/custom/receipt-context.js";
import { receiptScope } from "../src/custom/receipt-sites.js";
const tasks = new Map();
function serial(tabId, fn) {
  const result = (tasks.get(tabId) || Promise.resolve()).then(fn);
  const settled = result.catch(() => {});
  tasks.set(tabId, settled);
  void settled.finally(() => {
    if (tasks.get(tabId) === settled) tasks.delete(tabId);
  });
  return result;
}
export async function observeReceiptContext(message, sender) {
  if (
    !sender.documentId ||
    sender.frameId !== 0 ||
    !sender.tab?.id ||
    sender.url !== message.url ||
    !receiptSite(sender.url)
  )
    throw Error(
      "Receipt observation requires the current application document",
    );
  const epoch = JobsPrivateSession.epoch,
    tabId = sender.tab.id;
  return serial(tabId, async () => {
    JobsPrivateSession.assertCurrent(epoch);
    const posting = receiptPosting(sender.url);
    let context = await receiptContext(tabId, sender.url);
    if (posting && !context) {
      await forgetSubmitAttempt(tabId);
      context = { jobUrl: publicJobUrl(posting.jobUrl), at: Date.now() };
      JobsPrivateSession.assertCurrent(epoch);
      await JobsPrivateSession.commit(epoch, { [key(tabId)]: context });
    } else if (
      !posting &&
      !/(?:application|apply|resume|candidate|profile|thank|success|confirm|submit|login|register|signin|\/GQWeb\/)/i.test(
        new URL(sender.url).pathname,
      )
    ) {
      await chrome.storage.session.remove(key(tabId));
      await forgetSubmitAttempt(tabId);
      context = null;
    }
    if (message.type === "jobs:receipt-submit-observed" && context) {
      JobsPrivateSession.assertCurrent(epoch);
      await rememberSubmitAttempt(tabId, context.jobUrl, crypto.randomUUID());
    }
    if (message.type === "jobs:receipt-link-observed" && context && posting) {
      const next = receiptPosting(message.targetUrl);
      if (
        next &&
        next.scope === receiptScope(sender.url) &&
        new URL(sender.url).origin !== new URL(message.targetUrl).origin &&
        (!avatureCareerPosting(sender.url) ||
          avatureCareerApplyLink(sender.url, message.targetUrl))
      ) {
        await JobsPrivateSession.commit(epoch, {
          [key(tabId)]: {
            ...context,
            jobUrl: avatureCareerPosting(sender.url)
              ? publicJobUrl(sender.url)
              : context.jobUrl,
            targetUrl: publicJobUrl(next.jobUrl),
          },
        });
      }
    }
    return { ok: true, attributed: !!context };
  });
}
