import { avatureFolderPage } from "./avature-site.js";
import {
  applicationStorage,
  pruneApplicationStorage,
} from "./application-storage.js";
import { companyApplication } from "./company-applications.js";
import { signInScope } from "./sign-in-scope.js";
import { JobsJobMatch } from "./job-match.js";
import { brandedOraclePosting } from "./oracle-site.js";
import { pinpointBrandedJobUrl } from "./pinpoint-site.js";
import { JobsBrand } from "./brand.js";
import { radancyPosting, phenomApplication } from "./phenom-entry.js";
import { icimsCareerApplyLink } from "./icims-entry.js";
import { successFactorsPostingKey } from "./successfactors-entry.js";
import {
  avatureCareerApplyLink,
  avatureCareerPosting,
  receiptJobUrl,
  sameReceiptPosting,
  leverReceiptJobUrl,
  receiptPosting,
  receiptScope,
} from "./receipt-sites.js";
import {
  ultiproAuthDigest,
  ultiproHostedStep,
  ultiproPosting,
  ultiproQuickApply,
} from "./ultipro-account.js";

// One application per tab: whether it has started, whether the person paused
// it, whether the Jobs website opened it, and which posting's Apply it has
// pressed. It follows the tab through the employer's own pages (sign-in,
// steps, a reload) and into the tabs it opens, which share its identity, and
// ends when the tab reaches another employer or closes. A record without a
// state is an application that has not started.
const storageKey = (tabId) => "jobsApplicationRun:" + tabId;
const states = { start: "started", resume: "started", pause: "paused" };
// Only pending operations live here; application state survives extension reloads.
const pending = new Map();
const opening = new Map();
function serialize(key, operation) {
  const task = (pending.get(key) || Promise.resolve())
    .catch(() => {})
    .then(operation);
  pending.set(key, task);
  const release = () => {
    if (pending.get(key) === task) pending.delete(key);
  };
  void task.then(release, release);
  return task;
}
/** @typedef {{state:string, company:string, host:string, at:number, id?:string, job?:string, entry?:{id:string,at:number}, queueScope?:string, fromJobs?:boolean, entered?:string, continuedEntry?:string, ukg?:{tabId:number, source:string, entryOrigin?:string, auth?:string}}} ApplicationRecord */

// Dover also serves /job/<uuid>, where the path contains no employer name.
// Its UUID identifies the posting across branded, generic and legacy links.
function doverPosting(url) {
  const id = url?.match(
    /^https:\/\/(?:jobs\.dover\.com\/|app\.dover\.(?:com|io)\/apply\/)[^/?#]+\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})(?:[/?#]|$)/i,
  )?.[1];
  return id ? "dover:posting:" + id.toLowerCase() : "";
}

async function doverQueueScope(tabId, url, previous) {
  if (previous?.startsWith("dover:company:")) return previous;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const name =
    tab?.url === url &&
    tab.status !== "loading" &&
    tab.title?.match(/^Apply for .+ at (.+)$/i)?.[1]?.trim();
  return name ? "dover:company:" + name.toLowerCase() : "";
}

// Only replace the generic URL fallback for a posting. The service's job
// identity and existing platform-specific keys stay unchanged.
function runJobKey(url) {
  const key = JobsJobMatch.key(url);
  const postingKey = successFactorsPostingKey(url);
  return postingKey && key && JSON.parse(key)[1] === "exact" ? postingKey : key;
}

function scope(url) {
  const page = new URL(url);
  const phenom = phenomApplication(url);
  if (phenom || radancyPosting(url)) {
    const company = "disneycareers.com";
    return {
      queueScope: company,
      company,
      host: page.host,
      job: phenom
        ? JSON.stringify([page.host, "phenom", phenom.id])
        : runJobKey(url),
    };
  }
  if (
    page.origin === "https://intuit.avature.net" ||
    avatureCareerPosting(url) ||
    avatureFolderPage(url)
  ) {
    const site = receiptScope(url);
    return {
      queueScope: site,
      company: site,
      host: page.host,
      job: JobsJobMatch.key(receiptPosting(url)?.jobUrl) || "",
    };
  }
  const ukg = ultiproPosting(url);
  const lever =
    leverReceiptJobUrl(url) || leverReceiptJobUrl(url, "already-received");
  let key = runJobKey(ukg || lever || url);
  if (key && JSON.parse(key)[1] === "path") {
    const receipt = receiptJobUrl(url);
    if (receipt) key = runJobKey(receipt);
  }
  const dayforceTenant =
    /(^|\.)dayforcehcm\.com$/.test(page.hostname) &&
    page.pathname.match(/^\/[^/]+\/([^/]+)\/candidateportal(?:\/|$)/)?.[1];
  const account = signInScope(url);
  const company = key && JobsJobMatch.companyFromKey(key);
  const kind = key && JSON.parse(key)[1];
  const hasJob =
    ukg ||
    brandedOraclePosting(page) ||
    pinpointBrandedJobUrl(url) ||
    (kind !== "exact" && (kind !== "path" || company || dayforceTenant));
  return {
    queueScope:
      account && !["dayforce"].includes(account)
        ? account
        : (key && JobsJobMatch.companyFromKey(key)) ||
          (dayforceTenant ? "dayforce:" + dayforceTenant : page.host),
    job: doverPosting(url) || (key && hasJob ? key : ""),
    company:
      (account && account !== "dayforce" ? account : "") ||
      (key && JobsJobMatch.companyFromKey(key)) ||
      (dayforceTenant ? JSON.stringify(["dayforce", dayforceTenant]) : ""),
    host: page.host,
  };
}
const accountSite = (host) =>
  /(^|\.)dayforcehcm\.com$/.test(host)
    ? "dayforce"
    : /^(careers\.tiktok\.com|lifeattiktok\.com)$/.test(host)
      ? "tiktok"
      : "";
const posting = (url) =>
  runJobKey(avatureCareerPosting(url) ? receiptPosting(url).jobUrl : url) ||
  new URL(url).origin + new URL(url).pathname;
// Sign-in and account pages carry no posting identity; within one site they
// still belong to the application that led there. A tab Jobs opened belongs
// to the first employer it reaches.
function sameApplication(record, current) {
  if (!record.state) return true;
  if (current.job?.startsWith("dover:posting:") && record.job === current.job)
    return true;
  // Jobs on older UKG pages can return to a tenantless URL on their own board.
  if (
    record.host === current.host &&
    /^recruiting\d*\.ultipro\.(?:com|ca)$/.test(current.host) &&
    [record.company, current.company].includes(current.host)
  )
    return true;
  return record.company && current.company
    ? record.company === current.company
    : record.host === current.host ||
        (!!accountSite(record.host) &&
          accountSite(record.host) === accountSite(current.host));
}

// Only a verified Apply link can carry the run into a different job identity.
function linkedFormScope(source, target) {
  if (radancyPosting(source) && phenomApplication(target)?.step === "apply")
    return scope(target);
  if (icimsCareerApplyLink(source, target)) return scope(target);
  if (avatureCareerApplyLink(source, target)) return { job: scope(target).job };
  // SmartRecruiters publishes a different ID for its hosted form.
  const form = new URL(target);
  const job = JobsJobMatch.key(target);
  const company = JobsJobMatch.companyFromKey(job);
  if (
    !/^https:\/\/jobs\.smartrecruiters\.com\/[^/?#]+\/\d{6,}(?:-[^/?#]*)?\/?(?:[?#].*)?$/.test(
      source,
    ) ||
    form.origin !== "https://jobs.smartrecruiters.com" ||
    form.username ||
    form.password ||
    !/^\/oneclick-ui\/company\/[^/]+\/(?:job|publication)\/[^/]+\/?$/.test(
      form.pathname,
    ) ||
    !company ||
    company !== JobsJobMatch.companyFromKey(JobsJobMatch.key(source))
  )
    throw Error("申请入口与岗位不匹配");
  return { job };
}
// A path key includes presentation details (title, confirmation route).
// Use the receipt resolver's posting identity before discarding the run.
// Other key types already have their own requisition or tenant semantics.
function differentJob(record, job) {
  if (!record?.job || !job || record.entered === job) return false;
  const previous = normalizedRunJob(record);
  if (previous === job) return false;
  if (!previous.startsWith('["') || !job.startsWith('["')) return true;
  const [host, kind, path] = JSON.parse(previous);
  const [nextHost, nextKind, nextPath] = JSON.parse(job);
  return !(
    kind === "path" &&
    nextKind === "path" &&
    host === nextHost &&
    sameReceiptPosting("https://" + host + path, "https://" + host + nextPath)
  );
}
// Older builds stored the guest form's path as a separate Dayforce job.
function normalizedRunJob(record) {
  if (accountSite(record.host) !== "dayforce" || !record.job) return record.job;
  const [host, kind, path] = JSON.parse(record.job);
  if (kind === "path" && path?.endsWith("/apply/manualApplication"))
    return JobsJobMatch.key(`https://${host}${path}`);
  return record.job;
}

// Older direct Apply claims contain the exact URL key but no posting ID.
// Preserve them when the user reloads the extension on an open posting.
function restorePostingClaim(record) {
  if (
    record?.job ||
    typeof record?.entered !== "string" ||
    !record.entered.startsWith('["')
  )
    return;
  try {
    const [host, kind, path, query] = JSON.parse(record.entered);
    if (kind !== "exact") return;
    const job = successFactorsPostingKey(`https://${host}${path}?${query}`);
    if (job) {
      record.job = job;
      record.entered = job;
    }
  } catch {
    // Leave an unrecognized legacy claim intact.
  }
}
/** @param {number} tabId @param {string} url @param {"read"|"start"|"pause"|"resume"|"enter"|"continue-entry"} action @param {string} [entryTarget] @param {{origin?:string, digest?:string}} [referrer] @param {boolean} [measureEntry] */
export async function applicationRun(
  tabId,
  url,
  action,
  entryTarget,
  referrer,
  measureEntry = false,
) {
  await opening.get(tabId);
  return serialize("applications", () =>
    changeApplication(tabId, url, action, entryTarget, referrer, measureEntry),
  );
}
async function changeApplication(
  tabId,
  url,
  action,
  entryTarget,
  referrer,
  measureEntry,
) {
  const key = storageKey(tabId);
  const stored = /** @type {ApplicationRecord | undefined} */ (
    (await applicationStorage.get(key))[key]
  );
  const hosted = ultiproHostedStep(url);
  const ukg = stored?.ukg?.tabId === tabId ? stored.ukg : null;
  const entryOrigin = ukg && ultiproQuickApply(ukg.source, url);
  const auth = hosted && ukg ? await ultiproAuthDigest(url) : "";
  const continued =
    auth &&
    (ukg.auth === auth ||
      (ukg.auth
        ? referrer?.digest === ukg.auth
        : referrer?.origin ===
          (ukg.entryOrigin || new URL(ukg.source).origin)));
  if (hosted && !continued) {
    // A tab update can precede the new document's browser referrer. An
    // unverified account page may never create a fresh application.
    if (referrer && ukg) {
      const { ukg: discarded, ...withoutAuth } = stored;
      await applicationStorage.set({ [key]: withoutAuth });
    }
    return { state: "", fromJobs: false, entered: false };
  }
  const current = scope(continued || entryOrigin ? ukg.source : url);
  restorePostingClaim(stored);
  const newJob = differentJob(stored, current.job);
  let record =
    stored &&
    !newJob &&
    (sameApplication(stored, current) || stored.entered === posting(url))
      ? stored
      : null;
  if (stored && !record) {
    await applicationStorage.remove(key);
    await companyApplication(tabId, "", "release");
  }
  const dover = current.job?.startsWith("dover:posting:");
  if (dover) {
    current.queueScope = await doverQueueScope(tabId, url, record?.queueScope);
    // Relinquish an older host-wide claim so the new employer claim wakes
    // this tab even when both queue entries would independently be first.
    if (record?.queueScope && !current.queueScope)
      await companyApplication(tabId, "", "release");
  }
  // A child initially inherits its opener even before its URL is known.
  // Only a verified posting may carry the claim time into a form.
  const entry = record?.entry;
  const age = Date.now() - entry?.at;
  const measured =
    measureEntry &&
    action === "read" &&
    !hosted &&
    !entryOrigin &&
    entry?.id &&
    Number.isSafeInteger(entry.at) &&
    age >= 0 &&
    age < 10000 &&
    entry.id === record.id &&
    current.job &&
    current.job === record.job &&
    record.state === "started";
  if (record?.state && record.state !== "finished") {
    if (measured || action === "pause" || age >= 10000 || age < 0)
      delete record.entry;
    record = {
      ...record,
      id: record.id || crypto.randomUUID(),
      job: normalizedRunJob(record) || current.job,
      queueScope: dover
        ? current.queueScope
        : record.queueScope || current.queueScope,
    };
    if (continued) record.ukg = { ...ukg, auth };
    else if (entryOrigin)
      record.ukg = { tabId, source: ukg.source, entryOrigin };
    else {
      const source = ultiproPosting(url);
      if (source) record.ukg = { tabId, source };
      else delete record.ukg;
    }
    await applicationStorage.set({ [key]: record });
  }
  const queue = (resume = false) =>
    record.queueScope
      ? companyApplication(tabId, record.queueScope, "claim", {
          paused: record.state === "paused",
          application: record.id,
          resume,
        })
      : { state: record.state === "paused" ? "paused" : "queued" };
  if (action === "read") {
    const state =
      record?.state && record.state !== "finished"
        ? (await queue()).state
        : record?.state || "";
    return {
      state,
      ...(measured && state === "started" ? { entryAt: entry.at } : {}),
      ...(record?.id ? { id: record.id } : {}),
      fromJobs: !!record?.fromJobs,
      entered: !!record?.entered && record.entered === posting(url),
      ...(continued && record?.ukg ? { accountSource: ukg.source } : {}),
    };
  }
  if (action === "enter" || action === "continue-entry") {
    if (record?.state !== "started" || (await queue()).state !== "started")
      throw Error("申请尚未开始");
    const claim = action === "enter" ? "entered" : "continuedEntry";
    const job = posting(url);
    if (record[claim] === job) return { ok: false };
    await applicationStorage.set({
      [key]: {
        ...record,
        [claim]: job,
        ...(measureEntry && action === "enter" && current.job
          ? { entry: { id: record.id, at: Date.now() } }
          : {}),
        ...(action === "enter" && entryTarget
          ? linkedFormScope(url, entryTarget)
          : {}),
      },
    });
    return { ok: true };
  }
  const state = states[action];
  if (!state) throw Error("Unknown application action");
  // An explicit pause then resume on the same posting renews only entry.
  // Reloads, chooser pages and account steps retain their claims.
  if (
    action === "resume" &&
    record?.state === "paused" &&
    record.entered === posting(url) &&
    (successFactorsPostingKey(url) ||
      (avatureCareerPosting(url) &&
        new URL(url).hostname.endsWith(".avature.net")))
  ) {
    delete record.entered;
    delete record.entry;
  }
  if (record?.state === "finished") {
    delete record.entry;
    delete record.entered;
    delete record.continuedEntry;
  }
  record = {
    ...record,
    ...(record?.state && record.state !== "finished" ? {} : current),
    // Starting again after a receipt is another application.
    id:
      record?.id && record.state !== "finished"
        ? record.id
        : crypto.randomUUID(),
    state,
    at: Date.now(),
  };
  const source = ultiproPosting(url);
  if (source) record.ukg = { tabId, source };
  await applicationStorage.set({ [key]: record });
  return queue(action !== "pause");
}

const jobsLaunch = () => ({
  state: "",
  company: "",
  host: "",
  fromJobs: true,
  at: Date.now(),
});

// Batch launches are already verified by the website bridge. Use the same
// transaction as the first run read, even if the page loads before create
// returns. Chrome need not report an opener for extension-created tabs.
export function openJobsTab(windowId, url) {
  return serialize("applications", async () => {
    const tab = await chrome.tabs.create({ windowId, active: false, url });
    if (tab.id === undefined) throw Error("未能打开岗位");
    await applicationStorage.set({ [storageKey(tab.id)]: jobsLaunch() });
  });
}

// A tab opened from the Jobs website is an application Jobs started; a tab an
// application opens (its Apply, an account page) joins that application.
async function opened(tab) {
  if (tab.id === undefined || tab.openerTabId === undefined) return;
  const parentKey = storageKey(tab.openerTabId);
  await pending.get("applications")?.catch(() => {});
  const [opener, saved] = await Promise.all([
    chrome.tabs.get(tab.openerTabId).catch(() => null),
    applicationStorage.get(parentKey),
  ]);
  const parent = /** @type {ApplicationRecord | undefined} */ (
    saved[parentKey]
  );
  const website = (() => {
    try {
      return new URL(opener?.url || "").origin === JobsBrand.origin;
    } catch {
      return false;
    }
  })();
  const record = website
    ? jobsLaunch()
    : parent?.state && parent.state !== "finished"
      ? { ...parent, at: Date.now() }
      : null;
  if (record) await applicationStorage.set({ [storageKey(tab.id)]: record });
  // The opener's click is answered: its application continues in this tab.
  if (record && !website)
    void Promise.resolve(
      chrome.tabs.sendMessage(tab.openerTabId, {
        type: "jobs:application-tab-opened",
      }),
    ).catch(() => {});
}

// Re-renders and redirects of the same application cannot repeat a login.
// Another application gets a fresh claim after the company queue admits it.
/** @param {string} url @param {"check"|"begin"|"reset"} action @param {string} kind */
export async function signInAttempt(
  url,
  action,
  kind = "sign-in",
  storage = applicationStorage,
  applicationId = "",
) {
  if (!applicationId) throw Error("Application identity required");
  const host = new URL(url).host;
  const key =
    "jobsApplicationSignIn:" +
    applicationId +
    ":" +
    (kind === "identify" ? host : signInScope(url) || host) +
    ":" +
    kind;
  return serialize("jobsSignIn:operations", async () => {
    const attempted = !!(await storage.get(key))[key];
    if (action === "check") return { attempted };
    if (action === "reset") {
      await storage.remove(key);
      return { ok: true };
    }
    if (action !== "begin") throw Error("Unknown application action");
    if (attempted) return { ok: false };
    await storage.set({ [key]: Date.now() });
    return { ok: true };
  });
}
export async function clearSignInAttempts(storage = applicationStorage) {
  return serialize("jobsSignIn:operations", async () => {
    const keys = storage.getKeys
      ? await storage.getKeys()
      : Object.keys(await storage.get(null));
    await storage.remove(
      keys.filter((key) => /^(jobsSignIn|jobsApplicationSignIn):/.test(key)),
    );
  });
}

// A replay may arrive after the run was stored but before the queue was
// released. Return the same identity and complete both writes in order.
export async function settleApplication(tabId, url, expectedId = "") {
  await opening.get(tabId);
  return serialize("applications", async () => {
    const key = storageKey(tabId);
    const record = /** @type {ApplicationRecord|undefined} */ (
      (await applicationStorage.get(key))[key]
    );
    if (!record || (expectedId && record.id !== expectedId)) return null;
    const current = scope(url);
    if (!sameApplication(record, current) || differentJob(record, current.job))
      return null;
    const changed = record.state !== "finished";
    const id = record.id || crypto.randomUUID();
    if (changed || !record.id)
      await applicationStorage.set({
        [key]: {
          ...record,
          ...(!record.state ? current : {}),
          id,
          state: "finished",
        },
      });
    await companyApplication(tabId, "", "release", { finished: true });
    return { id, changed, fromJobs: !!record.fromJobs };
  });
}

export async function finishApplication(tabId, url) {
  return (await settleApplication(tabId, url))?.changed ?? false;
}

// The service already holds this posting's confirmed receipt (possibly under
// another requisition variant). Nothing on this page can lead to a valid
// submission, so end the application before it signs in or fills; its frames
// restart at the run gate and show the earlier outcome.
export async function endConfirmedApplication(tabId, url) {
  if (!(await finishApplication(tabId, url))) return false;
  await chrome.tabs
    .sendMessage(tabId, {
      type: "jobs:application-run-changed",
      state: "finished",
    })
    .catch(() => {});
  return true;
}
// Tab IDs start over with the browser, so a tab-keyed record written in its
// previous session names an unrelated tab now. Keep only what this session
// wrote (the worker starts with the browser), then drop what depended on the rest.
export async function forgetEarlierBrowserSession(
  started = performance.timeOrigin,
) {
  return serialize("applications", async () => {
    const stale = [];
    for (const key of await applicationStorage.getKeys()) {
      if (!/^(?:jobsApplicationRun|jobsTabSubmit):\d+$/.test(key)) continue;
      const record = /** @type {{at?:number}|undefined} */ (
        (await applicationStorage.get(key))[key]
      );
      if (!(Number(record?.at) >= started)) stale.push(key);
    }
    if (stale.length) await applicationStorage.remove(stale);
    const live = await pruneApplicationStorage();
    await companyApplication(0, "", "prune", { applications: live });
  });
}
export function initializeApplicationRuns() {
  chrome.runtime?.onStartup?.addListener(
    () => void forgetEarlierBrowserSession().catch(() => {}),
  );
  void serialize("applications", pruneApplicationStorage).catch(() => {});
  chrome.tabs.onCreated.addListener((tab) => {
    const task = opened(tab).catch(() => {});
    opening.set(tab.id, task);
    void task.then(() => {
      if (opening.get(tab.id) === task) opening.delete(tab.id);
    });
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void serialize("applications", async () => {
      await opening.get(tabId);
      await applicationStorage.remove(storageKey(tabId));
      await companyApplication(tabId, "", "release");
    }).catch(() => {});
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    const url =
      change.url ||
      ((change.title || change.status === "complete") &&
        doverPosting(tab?.url) &&
        tab.url);
    if (url) void applicationRun(tabId, url, "read").catch(() => {});
  });
  void companyApplication(0, "", "prune").catch(() => {});
}
