import { eightfoldPostingHint, launchPosting } from "./availability-context.js";
import {
  avatureFolderPage,
  avaturePage,
  siemensSoftwareLink,
  siemensSoftwarePosting,
} from "./avature-site.js";
import {
  applicationStorage,
  pruneApplicationStorage,
} from "./application-storage.js";
import { companyApplication } from "./company-applications.js";
import { signInScope } from "./sign-in-scope.js";
import { JobsJobMatch } from "./job-match.js";
import {
  brandedOraclePosting,
  oracleCareersTenantPosting,
} from "./oracle-site.js";
import { pinpointBrandedJobUrl } from "./pinpoint-site.js";
import { JobsBrand } from "./brand.js";
import { JobsRequests } from "./sync-requests.js";
import { radancyPosting, phenomApplication } from "./phenom-entry.js";
import { icimsCareerApplyLink } from "./icims-entry.js";
import {
  successFactorsPosting,
  successFactorsPostingKey,
} from "./successfactors-entry.js";
import {
  avatureCareerApplyLink,
  avatureCareerPosting,
  receiptJobUrl,
  sameReceiptPosting,
  leverReceiptJobUrl,
  oracleCandidateRoute,
  receiptPosting,
  receiptScope,
} from "./receipt-sites.js";
import {
  ultiproAuthDigest,
  ultiproHostedStep,
  ultiproPosting,
  ultiproQuickApply,
  ultiproRegistrationPosting,
} from "./ultipro-account.js";

// One application per tab: whether it has started, whether the person paused
// it, whether the Jobs website opened it, and which posting's Apply it has
// pressed. It follows the tab through the employer's own pages (sign-in,
// steps, a reload) and into the tabs it opens, which share its identity, and
// ends when the tab reaches another employer or closes. A record without a
// state is an application that has not started.
const storageKey = (tabId) => "jobsApplicationRun:" + tabId;
export { storageKey as applicationRunKey };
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
/** @typedef {{state:string, company:string, host:string, at:number, id?:string, job?:string, entry?:{id:string,at:number}, queueScope?:string, doverCompany?:string, fromJobs?:boolean, launchUrl?:string, entered?:string, icimsLogin?:boolean, sapReq?:string, siemensReq?:string, oracleSite?:string, postingAttempt?:{count:number,at:number,answered?:"tab"|"form"}, continuedEntry?:string, ukg?:{tabId:number, source:string, entryOrigin?:string, auth?:string}}} ApplicationRecord */

// Dover also serves /job/<uuid>, where the path contains no employer name.
// Its UUID identifies the posting across branded, generic and legacy links.
function doverPosting(url) {
  const id = url?.match(
    /^https:\/\/(?:jobs\.dover\.com\/|app\.dover\.(?:com|io)\/apply\/)[^/?#]+\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})(?:[/?#]|$)/i,
  )?.[1];
  return id ? "dover:posting:" + id.toLowerCase() : "";
}

// The same employer can have branded links and /job/ links. Use the
// public posting's company name, matching the title-based queue on visible tabs.
async function publicDoverCompany(job) {
  const id = job.slice("dover:posting:".length);
  const response = await fetch(
    "https://app.dover.com/api/v1/inbound/application-portal-job/" + id,
    {
      credentials: "omit",
      redirect: "error",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    },
  );
  if (!response.ok) return "";
  const data = await response.json();
  return data?.id === id &&
    data.is_private === false &&
    typeof data.client_name === "string"
    ? data.client_name.trim()
    : "";
}

const resolvingDover = new Set();
function resolveDoverCompany(tabId, record) {
  const key = storageKey(tabId);
  const request = key + ":" + record.id;
  if (resolvingDover.has(request)) return;
  resolvingDover.add(request);
  // Fetch concurrently outside the application lock. Admit pending lookups
  // in request order even if the second posting responds first.
  const lookup = publicDoverCompany(record.job)
    .catch(() => publicDoverCompany(record.job))
    .catch(() => "");
  void serialize("dover", async () => {
    const name = await lookup;
    if (!name) return;
    await serialize("applications", async () => {
      const live = /** @type {ApplicationRecord | undefined} */ (
        (await applicationStorage.get(key))[key]
      );
      if (
        !live ||
        live.id !== record.id ||
        live.state !== "started" ||
        live.job !== record.job ||
        live.queueScope
      )
        return;
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (doverPosting(tab?.url) !== live.job) return;
      live.doverCompany = name;
      live.queueScope = "dover:company:" + name.toLowerCase();
      await applicationStorage.set({ [key]: live });
      await companyApplication(tabId, live.queueScope, "claim", {
        application: live.id,
      });
    });
  })
    .catch(() => {})
    .finally(() => resolvingDover.delete(request));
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
  // Use the published tenant mapping only inside the run. The board and
  // receipt ledger keep their own public posting keys.
  const tenantPosting = oracleCareersTenantPosting(page);
  if (tenantPosting) return scope(tenantPosting);
  const oracleSite = oracleCandidateRoute(url)?.site;
  if (siemensSoftwarePosting(url)) {
    const company = "https://jobs.siemens.com";
    return {
      company,
      queueScope: company,
      host: page.host,
      job: runJobKey(url),
    };
  }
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
  if (avaturePage(url) || avatureCareerPosting(url)) {
    const site = receiptScope(url);
    return {
      queueScope: site,
      company: site,
      host: page.host,
      job: JobsJobMatch.key(receiptPosting(url)?.jobUrl) || "",
    };
  }
  const ukg = ultiproRegistrationPosting(page) || ultiproPosting(url);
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
  const account = signInScope(ukg || url);
  const sapReq =
    account?.startsWith("successfactors:") &&
    page.searchParams.get("career_job_req_id");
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
    ...(oracleSite ? { oracleSite } : {}),
    ...(sapReq && /^\d+$/.test(sapReq) ? { sapReq } : {}),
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
  if (
    record.oracleSite &&
    current.oracleSite &&
    record.oracleSite !== current.oracleSite
  )
    return false;
  if (record.sapReq && current.sapReq && record.sapReq !== current.sapReq)
    return false;
  if (current.job?.startsWith("dover:posting:") && record.job === current.job)
    return true;
  // Jobs on older UKG pages can return to a tenantless URL on their own board.
  if (
    record.host === current.host &&
    /^recruiting\d*\.ultipro\.(?:com|ca)$/.test(current.host) &&
    [record.company, current.company].includes(current.host)
  )
    return true;
  if (record.company && current.company)
    return record.company === current.company;
  // The top page and its form can use different aliases of the same ATS.
  // Compare their canonical posting keys before falling back to raw hosts.
  if (record.job && record.job === current.job) return true;
  return (
    record.host === current.host ||
    (!!accountSite(record.host) &&
      accountSite(record.host) === accountSite(current.host))
  );
}

// Only a verified Apply link can carry the run into a different job identity.
function linkedFormScope(source, target) {
  if (typeof target === "object") {
    if (
      siemensSoftwareLink(source, target.href) &&
      typeof target.requisition === "string" &&
      /^\d+$/.test(target.requisition)
    )
      return { siemensReq: target.requisition };
    throw Error("申请入口与岗位不匹配");
  }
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
  const before = JSON.parse(previous);
  const after = JSON.parse(job);
  const [host, kind, path] = before;
  const [nextHost, nextKind, nextPath] = after;
  if (
    kind === nextKind &&
    kind === "tiktok" &&
    accountSite(host) === "tiktok" &&
    accountSite(nextHost) === "tiktok"
  )
    return path !== nextPath;
  if (kind === nextKind && kind === "workday") {
    const alias = ([domain, , ...parts]) => {
      const match = domain.match(
        /^(?:([^.]+)\.)?(wd\d+)\.myworkday(jobs|site)\.com$/,
      );
      if (!match || !!match[1] !== (match[3] === "jobs")) return null;
      const tenant = match[1] || parts.shift();
      return tenant && parts.length === 1
        ? JSON.stringify([match[2], tenant.toLowerCase(), parts[0]])
        : null;
    };
    const identity = alias(before);
    if (identity && identity === alias(after)) return false;
  }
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

function launchKey(record) {
  return normalizedRunJob(record) || JobsJobMatch.key(record.launchUrl);
}

function eightfoldDestination(host, company, page) {
  const tenant = host.match(/^(?:jobs|careers)\.([a-z0-9-]+)\.[a-z]+$/)?.[1];
  return (
    tenant &&
    company === "workday:" + tenant &&
    page.protocol === "https:" &&
    page.searchParams.get("source")?.toLowerCase() === "eightfold" &&
    /\/apply\/?$/i.test(page.pathname)
  );
}

function verifiedTransition(record, url, keys) {
  const previous = record.fromJobs && launchKey(record);
  const current = JobsJobMatch.key(url);
  return (
    !!previous &&
    !!current &&
    Array.isArray(keys) &&
    keys.includes(previous) &&
    keys.includes(current)
  );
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
// A tab update can arrive before the destination document reports its
// referrer. A pending transition must neither erase nor activate the run.
function accountTransition(record, url, current) {
  if (!record?.state || record.state === "finished") return "";
  const page = new URL(url);
  if (page.protocol !== "https:" || page.port || page.username || page.password)
    return "";
  if (
    page.host === "login.icims.com" &&
    /^\/u\/(?:login(?:\/(?:identifier|password))?|mfa-webauthn-platform-enrollment)\/?$/.test(
      page.pathname,
    ) &&
    /^[^.]+\.icims\.com$/.test(record.host) &&
    record.host !== page.host &&
    record.job?.startsWith('["') &&
    JSON.parse(record.job)[1] === "icims"
  )
    return "icims";
  const attempt = record.postingAttempt;
  if (
    !attempt ||
    attempt.answered === "form" ||
    record.company?.startsWith("successfactors:") ||
    page.searchParams.getAll("career_job_req_id").length > 1 ||
    (page.searchParams.has("career_job_req_id") && !current.sapReq) ||
    !current.company?.startsWith("successfactors:") ||
    !/^\/careers?\/?$/.test(page.pathname) ||
    page.searchParams.getAll("company").length !== 1 ||
    !page.searchParams.get("company")?.trim()
  )
    return "";
  const age = Date.now() - attempt.at;
  return age >= 0 && age < 60000 ? "successfactors" : "";
}

/** @param {number} tabId @param {string} url @param {"read"|"start"|"pause"|"resume"|"enter"|"continue-entry"} action @param {string | {href:string, requisition:string}} [entryTarget] @param {{origin?:string, digest?:string}} [referrer] @param {boolean} [measureEntry] @param {boolean} [retryPosting] */
export async function applicationRun(
  tabId,
  url,
  action,
  entryTarget,
  referrer,
  measureEntry = false,
  retryPosting = false,
) {
  // An identity provider is a temporary stop, never a posting. Keep the
  // existing tab record private and recheck the actual destination on return.
  if (
    URL.canParse(url) &&
    new URL(url).origin === "https://accounts.google.com"
  )
    return { state: "", fromJobs: false, entered: false };
  await opening.get(tabId);
  const read = (keys = undefined) =>
    serialize("applications", () =>
      changeApplication(
        tabId,
        url,
        action,
        entryTarget,
        referrer,
        measureEntry,
        retryPosting,
        keys,
      ),
    );
  const result = await read();
  if (!result.verifyPosting) return result;
  // A cross-entry read must not hold up application state in other tabs.
  const match = await JobsRequests.resolveJob(url).catch(() => null);
  if ((await chrome.tabs.get(tabId).catch(() => null))?.url !== url)
    return { state: "", fromJobs: false, entered: false };
  return read(match?.identity_job_keys || []);
}
async function changeApplication(
  tabId,
  url,
  action,
  entryTarget,
  referrer,
  measureEntry,
  retryPosting,
  verifiedKeys,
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
  // Jobsyn redirects to a locale chosen by the portal. Consume the link
  // only on the matching JobDetail, before comparing the two URL keys.
  if (stored?.siemensReq) {
    const folder = avatureFolderPage(url);
    if (
      folder?.step === "detail" &&
      folder.id === stored.siemensReq &&
      stored.company === current.company
    ) {
      Object.assign(stored, current);
      delete stored.siemensReq;
    }
  }
  restorePostingClaim(stored);
  // The board and Workday use unrelated ID namespaces. Only a recent
  // claimed Apply, returning from the branded board to its matching tenant,
  // may carry this tab's run. This never creates a server posting alias.
  if (
    action === "read" &&
    stored?.fromJobs &&
    stored.state === "started" &&
    stored.entry &&
    stored.entry.id === stored.id &&
    Date.now() >= stored.entry.at &&
    Date.now() - stored.entry.at < 10000 &&
    eightfoldPostingHint.test(stored.launchUrl || "") &&
    stored.entered === JobsJobMatch.key(stored.launchUrl) &&
    current.job &&
    eightfoldDestination(stored.host, current.company, new URL(url))
  ) {
    // tabs.onUpdated precedes the content script's authenticated top-frame read.
    if (!referrer) return { state: "", fromJobs: false, entered: false };
    if (referrer.origin === "https://" + stored.host)
      Object.assign(stored, current);
  }
  const transition = accountTransition(stored, url, current);
  if (transition) {
    const hostedLogin =
      transition === "icims" &&
      stored.icimsLogin &&
      (!referrer || referrer.origin === "https://login.icims.com");
    if (!hostedLogin && action === "read" && !referrer)
      return { state: "", fromJobs: false, entered: false };
    if (
      hostedLogin ||
      (action === "read" && referrer?.origin === "https://" + stored.host)
    ) {
      if (transition === "icims") {
        // The shared login has no employer or job. Keep the original portal
        // identity so the return trip must match both.
        stored.icimsLogin = true;
        Object.assign(current, {
          host: stored.host,
          company: stored.company,
          job: stored.job,
        });
      } else {
        // Public posting numbers and SAP requisition IDs are different.
        // Consume this handoff once and queue under the destination tenant.
        Object.assign(stored, {
          host: current.host,
          company: current.company,
          queueScope: current.queueScope,
        });
        stored.postingAttempt.answered = "form";
      }
    }
  } else if (stored) delete stored.icimsLogin;
  const newJob = differentJob(stored, current.job);
  const same =
    stored &&
    !newJob &&
    (sameApplication(stored, current) || stored.entered === posting(url));
  let record = same ? stored : null;
  if (
    !record &&
    stored?.fromJobs &&
    action === "read" &&
    launchKey(stored) &&
    JobsJobMatch.key(url)
  ) {
    if (verifiedKeys === undefined) return { verifyPosting: true };
    if (verifiedTransition(stored, url, verifiedKeys)) {
      record = Object.assign(stored, current);
      if (record.state === "finished")
        await applicationStorage.set({ [key]: record });
    }
  }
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
    if (record.postingAttempt && measureEntry && action === "read")
      record.postingAttempt.answered = "form";
    if (measured || action === "pause" || age >= 10000 || age < 0)
      delete record.entry;
    record = {
      ...record,
      id: record.id || crypto.randomUUID(),
      job: normalizedRunJob(record) || current.job,
      ...(current.sapReq ? { sapReq: current.sapReq } : {}),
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
  const queue = (resume = false) => {
    if (dover && !record.queueScope && record.state === "started")
      resolveDoverCompany(tabId, record);
    return record.queueScope
      ? companyApplication(tabId, record.queueScope, "claim", {
          paused: record.state === "paused",
          application: record.id,
          posting: record.queueScope.startsWith("workday:")
            ? record.job
            : undefined,
          resume,
        })
      : { state: record.state === "paused" ? "paused" : "queued" };
  };
  if (action === "read") {
    const state =
      record?.state && record.state !== "finished"
        ? (await queue()).state
        : record?.state || "";
    return {
      state,
      ...(measured && state === "started" ? { entryAt: entry.at } : {}),
      ...(record?.id ? { id: record.id } : {}),
      ...(dover && record?.doverCompany
        ? { doverCompany: record.doverCompany }
        : {}),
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
    const repeated = record[claim] === job;
    const retryable =
      retryPosting &&
      measureEntry &&
      action === "enter" &&
      successFactorsPosting.test(url);
    // Serialize retries with ordinary claims. An older build may have saved
    // only the claim, before pressing even the menu toggle.
    const previous = repeated ? record.postingAttempt : undefined;
    const count = repeated ? (previous?.count ?? 1) : 0;
    if (previous?.answered && retryable)
      return { ok: false, answered: previous.answered };
    if (repeated && (!retryable || count >= 3)) return { ok: false };
    const now = Date.now();
    if (previous && now - previous.at < 10000 && now >= previous.at)
      return { ok: false, waitMs: 10000 - (now - previous.at) };
    const attempt = retryable ? { count: count + 1, at: now } : undefined;
    await applicationStorage.set({
      [key]: {
        ...record,
        [claim]: job,
        ...(attempt ? { postingAttempt: attempt } : {}),
        ...(measureEntry &&
        action === "enter" &&
        (current.job || eightfoldPostingHint.test(url))
          ? { entry: { id: record.id, at: Date.now() } }
          : {}),
        ...(action === "enter" && entryTarget
          ? linkedFormScope(url, entryTarget)
          : {}),
      },
    });
    return attempt ? { ok: true, canRetry: attempt.count < 3 } : { ok: true };
  }
  const state = states[action];
  if (!state) throw Error("Unknown application action");
  // An explicit pause then resume on the same posting renews only entry.
  // Reloads, chooser pages and account steps retain their claims.
  if (
    action === "resume" &&
    record?.state === "paused" &&
    record.entered === posting(url) &&
    (record.postingAttempt ||
      successFactorsPostingKey(url) ||
      (avatureCareerPosting(url) &&
        new URL(url).hostname.endsWith(".avature.net")))
  ) {
    delete record.postingAttempt;
    delete record.entered;
    delete record.entry;
  }
  if (record?.state === "finished") {
    delete record.entry;
    delete record.postingAttempt;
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

const jobsLaunch = (url) => ({
  launchUrl: launchPosting(url),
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
    await applicationStorage.set({ [storageKey(tab.id)]: jobsLaunch(url) });
    return tab.id;
  });
}

// A tab opened from the Jobs website is an application Jobs started; a tab an
// application opens (its Apply, an account page) joins that application.
async function opened(tab) {
  if (tab.id === undefined || tab.openerTabId === undefined) return;
  const parentKey = storageKey(tab.openerTabId);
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
  if (!website && parent?.postingAttempt && parent.state === "started") {
    parent.postingAttempt.answered = "tab";
    await applicationStorage.set({ [parentKey]: parent });
  }
  const record = website
    ? jobsLaunch(tab.pendingUrl || tab.url)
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
export async function settleApplication(
  tabId,
  url,
  expectedId = "",
  verifiedKeys = undefined,
) {
  await opening.get(tabId);
  return serialize("applications", async () => {
    const key = storageKey(tabId);
    const record = /** @type {ApplicationRecord|undefined} */ (
      (await applicationStorage.get(key))[key]
    );
    if (!record || (expectedId && record.id !== expectedId)) return null;
    const current = scope(url);
    const matches =
      sameApplication(record, current) && !differentJob(record, current.job);
    if (
      !matches &&
      (!verifiedTransition(record, url, verifiedKeys) ||
        (await chrome.tabs.get(tabId).catch(() => null))?.url !== url)
    )
      return null;
    const changed = record.state !== "finished";
    const id = record.id || crypto.randomUUID();
    if (changed || !record.id || !matches)
      await applicationStorage.set({
        [key]: {
          ...record,
          ...(!record.state || !matches ? current : {}),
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
export async function endConfirmedApplication(
  tabId,
  url,
  verifiedKeys = undefined,
) {
  if (!(await settleApplication(tabId, url, "", verifiedKeys))?.changed)
    return false;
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
    const task = serialize("applications", () => opened(tab)).catch(() => {});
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
