import { signInPlatform } from "./sign-in-scope.js";
import {
  successFactorsPosting,
  successFactorsPostingHint,
} from "./successfactors-entry.js";
import { openJobsTab } from "./application-run.js";
import { embeddedPosting } from "./embedded-posting.js";
import { effectiveAutofillSettings } from "./autofill-settings.js";
import { JobsPrivateSession } from "./private-session.js";
import { JobsBrand } from "./brand.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsManagementModel } from "./management-model.js";
import { JobsManagementSync } from "./management-sync.js";
import { JobsRequests } from "./sync-requests.js";
import { linkedReceiptSource } from "./receipt-context.js";
/** @typedef {import('../../../../services/jobs-radar/web/src/manage/profile-types').Profile} Profile */
/** @typedef {{id:string, profile:Profile, last_sync?:string}} ProfileRecord */
/** @typedef {{id:string, profile:Profile, profileName:string, selectionSource:string, timestamp:string, lastSync?:string, resumeRef?:string, transcriptRef?:string}} TabProfile */
/** @typedef {{websiteJobId?:string, at:number, jobKey?:string, companyKey?:string}} TabBinding */
/** @typedef {{jobsProfilesList?:Array<{id:string,profileName:string,last_sync?:string}>, jobsKindProfiles?:Partial<Record<'intern'|'newgrad',string>>,jobsManualProfileDefault?:{id:string,at:number}}} ProfileState */
export let JobsTabProfiles;
export function initializeTabProfiles() {
  if (JobsTabProfiles) return;
  // Website links outlive an extension reload (local, not session storage) and
  // are indexed by both the exact link and its job identity, so a redirect or
  // application step of the same posting still finds the employment kind.
  const ORIGIN = JobsBrand.origin,
    RECOVERY = "jobsTabProfileRecoveryV2",
    LINKS = "jobsWebsiteLinksV2",
    LINK_TTL = 14 * 86400000;
  const MANUAL_DEFAULT = "jobsManualProfileDefault";
  const profileData = async (keys) =>
    /** @type {ProfileState} */ ({
      ...(await chrome.storage.local.get(
        keys.filter((key) => !["jobsProfilesList"].includes(key)),
      )),
      ...(await chrome.storage.session.get(
        keys.filter((key) => ["jobsProfilesList"].includes(key)),
      )),
    });
  const resolved = new Map();
  const pendingProfileReads = new Map();
  const recordEpoch = new WeakMap();
  let queue = Promise.resolve();
  const tabQueues = new Map();
  const tabRevisions = new Map();
  const operations = new Map();
  let operationNumber = 0;
  function assertTab(id) {
    const operation = operations.get(id);
    if (!operation) return;
    JobsPrivateSession.assertCurrent(operation.epoch);
    if ((tabRevisions.get(id) || 0) !== operation.revision)
      throw Error("申请标签页已关闭，请重新打开岗位");
  }
  const serial = (fn) => {
    const task = queue.then(fn);
    queue = task.catch(() => {});
    return task;
  };
  // Multiple frames ask for configuration at once. Their first binding and a
  // manual override must commit in order, without delaying other tabs.
  const inTab = (id, fn) => {
    const operation = {
      number: ++operationNumber,
      epoch: JobsPrivateSession.epoch,
      revision: tabRevisions.get(id) || 0,
      verifiedRecords: new WeakSet(),
      freshlyBound: false,
    };
    const task = (tabQueues.get(id) || Promise.resolve()).then(async () => {
      operations.set(id, operation);
      try {
        assertTab(id);
        const value = await fn();
        assertTab(id);
        return value;
      } finally {
        if (operations.get(id) === operation) operations.delete(id);
      }
    });
    const settled = task
      .catch(() => {})
      .finally(() => {
        if (tabQueues.get(id) === settled) tabQueues.delete(id);
      });
    tabQueues.set(id, settled);
    return task;
  };
  const safeUrl = (value) => {
    const u = new URL(value);
    if (!["https:", "http:"].includes(u.protocol) || u.username || u.password)
      throw Error("Invalid job URL");
    return u.href;
  };
  const urlKey = async (value) => {
    const u = new URL(value);
    // Unknown query keys and hash routes can identify different jobs. Keep
    // them in the identity, but persist only a digest, never login tokens.
    for (const k of [...u.searchParams.keys()])
      if (/^(utm_.+|gclid|fbclid|gh_src)$/i.test(k)) u.searchParams.delete(k);
    u.searchParams.sort();
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(u.href),
    );
    return (
      "sha256:" +
      Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("")
    );
  };
  const jobDigest = async (value) => {
    const key = JobsJobMatch?.key(value);
    if (!key) return null;
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(key),
    );
    return (
      "job:" +
      Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("")
    );
  };
  const linkKeys = async (value) =>
    [await urlKey(value), await jobDigest(value)].filter(Boolean);
  async function selected(id) {
    return /** @type {TabProfile | undefined} */ (
      (await JobsPrivateSession.readTab(id))["profile_" + id]
    );
  }
  async function metadata(id) {
    return /** @type {TabBinding | undefined} */ (
      (await chrome.storage.session.get("jobsTabBinding:" + id))[
        "jobsTabBinding:" + id
      ]
    );
  }
  /** @param {number} id @param {ProfileRecord} record */
  async function bind(
    id,
    record,
    websiteJobId,
    selectionSource = "default",
    url = undefined,
  ) {
    const value = {
      id: record.id,
      profileName: record.profile.profileName,
      profile: record.profile,
      selectionSource,
      timestamp: new Date().toISOString(),
      ...(record.last_sync ? { lastSync: record.last_sync } : {}),
    };
    const prior = !url ? await metadata(id) : null;
    // Starting a fresh filling run updates the Profile version, not the job
    // whose original identity permits a later ATS confirmation redirect.
    const jobKey = url
      ? await jobDigest(url)
      : prior?.websiteJobId === websiteJobId
        ? prior?.jobKey
        : null;
    assertTab(id);
    await JobsPrivateSession.commit(
      operations.get(id)?.epoch ?? JobsPrivateSession.epoch,
      {
        ["profile_" + id]: value,
        ["jobsResponseTab:" + id]: record.id,
        ["jobsTabBinding:" + id]: {
          websiteJobId,
          at: Date.now(),
          ...(jobKey ? { jobKey } : {}),
          companyKey: url
            ? JobsJobMatch.companyFromKey(JobsJobMatch.key(url)) || ""
            : prior?.companyKey || "",
        },
      },
    );
    const synchronized = JobsManagementSync.forProfile
      ? await JobsManagementSync.forProfile(record.id)
      : await JobsManagementSync.sync?.();
    assertTab(id);
    if (synchronized?.ok === false)
      throw Error("无法获取已保存回答，已暂停填写；请检查连接后重试");
    const operation = operations.get(id);
    if (operation)
      operation.freshlyBound = operation.verifiedRecords.has(record);
    return (await selected(id)) || value;
  }
  async function kindRecord(kind, operation) {
    let data = await profileData(["jobsProfilesList", "jobsKindProfiles"]);
    let map = JobsManagementModel.mappings(
      data.jobsProfilesList || [],
      data.jobsKindProfiles,
    );
    if (!map[kind]) {
      await JobsManagementSync.profiles();
      data = await profileData(["jobsProfilesList", "jobsKindProfiles"]);
      map = JobsManagementModel.mappings(
        data.jobsProfilesList || [],
        data.jobsKindProfiles,
      );
    }
    return map[kind] ? latest(map[kind], operation) : null;
  }
  // Only a successful lookup can say a posting isn't listed. Remember that
  // answer for nearby checks, but ask again on the next filling round.
  function cacheResolution(key, reply, epoch) {
    const matched =
      reply?.state === "matched" &&
      /^[a-f0-9]{24}$/.test(reply.job_id || "") &&
      Array.isArray(reply.kinds);
    // Never reuse submission history for identity or final navigation checks.
    // null is confirmed unlisted. undefined means no trustworthy response.
    const value = matched
      ? { job_id: reply.job_id, kinds: reply.kinds }
      : reply?.state === "unmatched"
        ? null
        : undefined;
    resolved.set(key, {
      at: Date.now(),
      value,
      epoch,
      through: operationNumber,
    });
    if (resolved.size > 1000) resolved.delete(resolved.keys().next().value);
    return value;
  }
  async function remoteJob(url, hint, operation, sourceUrl = undefined) {
    const epoch = JobsPrivateSession.epoch;
    const digest = await jobDigest(url);
    if (!digest || !JobsRequests?.resolveJob) return null;
    const key =
      digest + (hint || "") + (sourceUrl ? await urlKey(sourceUrl) : "");
    const cached = resolved.get(key);
    if (cached?.epoch === epoch) {
      // Requests already queued behind this tab's network wait share its
      // outcome too. A later retry never inherits a transport failure.
      if (cached.through >= operation.number) return cached.value;
      const age = Date.now() - cached.at;
      if (cached.value && age < 600000) return cached.value;
      if (cached.value === null && !operation.newRound && age < 30000)
        return null;
    }
    let reply;
    try {
      reply = await JobsRequests.resolveJob(url, hint, { sourceUrl });
    } catch (error) {
      if (error.code === "recovery_application_pause") throw error;
    }
    JobsPrivateSession.assertCurrent(epoch);
    return cacheResolution(key, reply, epoch);
  }
  async function rememberResolution(url, value, epoch) {
    const key = await jobDigest(url);
    JobsPrivateSession.assertCurrent(epoch);
    if (key && value) cacheResolution(key, value, epoch);
  }
  async function remember(tab, value, websiteJobId) {
    if (!tab?.url || !/^https?:/.test(tab.url)) return;
    await serial(async () => {
      const saved = (await chrome.storage.local.get(RECOVERY))[RECOVERY] || {};
      const old = saved[tab.id];
      // Chrome can reuse numeric tab IDs after a browser restart. Only extend
      // the URL history belonging to this exact binding snapshot.
      const same =
        old?.timestamp === value.timestamp &&
        old?.id === value.id &&
        old?.websiteJobId === websiteJobId;
      const urls = [
        ...new Set([...(same ? old.urls || [] : []), await urlKey(tab.url)]),
      ].slice(-20);
      const { profile, ...identity } = value;
      saved[tab.id] = { ...identity, websiteJobId, urls, at: Date.now() };
      // Keep recovery identities for seven days; full facts are never persisted.
      for (const [key, row] of Object.entries(saved)) {
        if (Date.now() - row.at > 7 * 86400000) delete saved[key];
        else delete row.profile;
      }
      await chrome.storage.local.set({ [RECOVERY]: saved });
    });
  }
  async function selectedForPosting(id, url) {
    const [value, binding, digest] = await Promise.all([
      selected(id),
      metadata(id),
      jobDigest(url),
    ]);
    return digest && binding?.jobKey === digest ? value : null;
  }
  async function ensure(sender, bindDefault = true, hostedSource = "") {
    const id = sender.tab?.id;
    if (id === undefined) return null;
    return inTab(id, () => ensureTab(sender, bindDefault, hostedSource));
  }
  async function ensureTab(
    sender,
    bindDefault,
    hostedSource = "",
    redirect = undefined,
  ) {
    const id = sender.tab.id;
    const operation = operations.get(id);
    const saved = await JobsPrivateSession.readTab(id);
    let value = /** @type {TabProfile | undefined} */ (saved["profile_" + id]);
    const binding = /** @type {TabBinding | undefined} */ (
      saved["jobsTabBinding:" + id]
    );
    const tab = await chrome.tabs.get(id);
    if (!tab) throw Error("申请标签页已关闭，请重新打开岗位");
    // Read the website's optional metadata at the destination. Navigation is
    // entirely native and never waits for this Profile lookup.
    const destination =
      tab.url === "about:blank" ? tab.pendingUrl : tab.url || tab.pendingUrl;
    if (hostedSource && destination !== sender.url) return null;
    const url =
      hostedSource ||
      (await linkedReceiptSource(id, destination)) ||
      destination;
    let website = await websiteLink(url);
    const source = !website && redirect?.target === url ? redirect.source : "";
    if (source) website = await websiteLink(source);
    const embedded = hostedSource ? null : await embeddedPosting(sender);
    // Supply a redirect hint on the first lookup instead of querying the
    // same URL twice. The server always checks direct identity first.
    const hint =
      website?.jobId ||
      (value &&
      bindDefault &&
      binding?.jobKey &&
      value?.selectionSource !== "manual" &&
      binding.jobKey !== (await jobDigest(url))
        ? binding.websiteJobId
        : undefined);
    let authoritative = embedded?.sourceUrl
      ? await remoteJob(
          embedded.url,
          website?.jobId,
          operation,
          embedded.sourceUrl,
        )
      : await remoteJob(url, hint, operation);
    if (!authoritative && source && !embedded?.sourceUrl && !website)
      authoritative = await remoteJob(source, undefined, operation);
    if (
      !authoritative &&
      !embedded?.sourceUrl &&
      embedded?.profileUrl &&
      sender.tab.url === destination
    ) {
      const form = await remoteJob(
        embedded.profileUrl,
        website?.jobId,
        operation,
      );
      if (form !== null) authoritative = form;
    }
    if (authoritative)
      website = {
        jobId: authoritative.job_id,
        kind: authoritative.kinds.length === 1 ? authoritative.kinds[0] : null,
        ambiguous: authoritative.kinds.length !== 1,
      };
    if (hostedSource) {
      if (
        value &&
        binding?.jobKey === (await jobDigest(url)) &&
        (!website || binding.websiteJobId === website.jobId)
      )
        return value;
      // A shared login is not an independent source for a Profile default.
      if (!website || website.ambiguous) return null;
      value = null;
    }
    const currentCompany = JobsJobMatch.companyFromKey(JobsJobMatch.key(url));
    if (
      value &&
      currentCompany &&
      binding?.companyKey &&
      currentCompany !== binding.companyKey
    ) {
      assertTab(id);
      await JobsPrivateSession.commit(operation.epoch, {}, [
        "profile_" + id,
        "jobsResponseTab:" + id,
        "jobsTabBinding:" + id,
      ]);
      value = null;
    }
    // A tab outlives a job. Preserve manual choices and login/step redirects
    // within the same job, but an explicitly different job starts a new binding.
    if (
      authoritative === undefined &&
      !website &&
      !(value && binding?.jobKey && binding.jobKey === (await jobDigest(url)))
    ) {
      if (!bindDefault) return null;
      throw Error("岗位匹配暂不可用，未选择默认 Profile，请稍后重试");
    }
    if (value && (!website || binding?.websiteJobId === website.jobId))
      return value;
    if (website) {
      // An explicit choice made in this tab for this very job survives a
      // browser restart; the website's pool is the default for everything else.
      const postingTab = hostedSource ? { ...tab, url } : tab;
      const manual = ((await recovered(postingTab, sender)) || []).filter(
        (row) =>
          row.selectionSource === "manual" &&
          row.websiteJobId === website.jobId,
      );
      const chosen =
        new Set(manual.map((row) => row.id)).size === 1
          ? await latest(manual[0].id, operation)
          : null;
      const manualDefault = await profileData([MANUAL_DEFAULT]);
      const record =
        chosen ||
        (website.ambiguous
          ? manualDefault[MANUAL_DEFAULT]?.id
            ? await latest(manualDefault[MANUAL_DEFAULT].id, operation)
            : null
          : await kindRecord(website.kind, operation));
      if (!record?.profile)
        throw Error("未找到岗位对应的 Profile，请选择资料后再填写");
      if (hostedSource && (await chrome.tabs.get(id)).url !== destination)
        return null;
      value = await bind(
        id,
        record,
        website.jobId,
        chosen || website.ambiguous ? "manual" : "resolved",
        url,
      );
      await remember(postingTab, value, website.jobId);
      return value;
    }
    value = await inherit(tab);
    if (value) return value;
    const data = await profileData([MANUAL_DEFAULT]);
    const recovery = await recovered(tab, sender);
    if (!recovery) return null;
    if (recovery.length) {
      const identities = new Set(
        recovery.map((r) => r.id + ":" + (r.websiteJobId || "")),
      );
      if (identities.size !== 1)
        throw Error(
          "恢复的申请页有多个资料身份，请在本页确认 Profile 后再填写",
        );
      const record = await latest(recovery[0].id, operation);
      value = await bind(
        id,
        record,
        recovery[0].websiteJobId,
        recovery[0].selectionSource || "restored",
        url,
      );
    } else if (bindDefault) {
      // Unknown to the website and the server: the Profile the owner last chose
      // by hand, never whichever job tab happened to be viewed last.
      const manual = data[MANUAL_DEFAULT]?.id
        ? await latest(data[MANUAL_DEFAULT].id, operation)
        : null;
      if (manual?.profile)
        value = await bind(id, manual, undefined, "default", url);
    }
    if (value) await remember(tab, value, recovery[0]?.websiteJobId);
    return value;
  }
  // Browser-restored tabs: the journal of URLs each binding visited (digests only).
  async function recovered(tab, sender) {
    let key;
    try {
      const url = tab.url || sender.url;
      // A tenant-only SAP login is shared across requisitions. Keep an
      // existing tab binding, but never restore another job from this URL.
      const page = new URL(url);
      if (
        signInPlatform(url) === "successfactors" &&
        /^\/careers?\/?$/.test(page.pathname) &&
        !page.searchParams.get("career_job_req_id")
      )
        return [];
      key = await urlKey(url);
    } catch {
      return null;
    }
    const rows = [];
    for (const row of Object.values(
      (await chrome.storage.local.get(RECOVERY))[RECOVERY] || {},
    )) {
      if (Date.now() - row.at >= 7 * 86400000 || !Array.isArray(row.urls))
        continue;
      for (const stored of row.urls) {
        // Read existing journals too, without their old query-stripping rule.
        let match = stored === key;
        if (!match && /^https?:/.test(stored))
          try {
            match = (await urlKey(stored)) === key;
          } catch {}
        if (match) {
          rows.push(row);
          break;
        }
      }
    }
    return rows;
  }
  async function inherit(tab, snapshot = undefined) {
    const id = tab.id;
    if (tab.openerTabId !== undefined && tab.openerTabId !== id) {
      // The opener may itself be a browser-restored tab whose content script
      // has not run yet. Recover its snapshot before inheriting it.
      const saved =
        snapshot || (await JobsPrivateSession.readTab(tab.openerTabId));
      let parent = /** @type {TabProfile | undefined} */ (
          saved["profile_" + tab.openerTabId]
        ),
        meta = /** @type {TabBinding | undefined} */ (
          saved["jobsTabBinding:" + tab.openerTabId]
        );
      if (!parent) {
        const opener = await chrome.tabs.get(tab.openerTabId).catch(() => null);
        if (opener) {
          parent = await ensure({ tab: opener, url: opener.url }, false);
          meta = await metadata(tab.openerTabId);
        }
      }
      if (parent) {
        const company = JobsJobMatch.companyFromKey(
          JobsJobMatch.key(tab.url || tab.pendingUrl),
        );
        if (company && meta?.companyKey && company !== meta.companyKey)
          return null;
        const value = await bind(
          id,
          {
            id: parent.id,
            profile: parent.profile,
            last_sync: parent.lastSync,
          },
          meta?.websiteJobId,
          parent.selectionSource || "inherited",
          tab.url || tab.pendingUrl,
        );
        await remember(tab, value, meta?.websiteJobId);
        return value;
      }
    }
    return null;
  }
  async function register(msg, sender) {
    if (
      sender.id !== chrome.runtime.id ||
      new URL(sender.url).origin !== ORIGIN ||
      sender.frameId > 0
    )
      throw Error("Invalid website");
    if (!Array.isArray(msg.links) || msg.links.length > 2000)
      throw Error("Invalid website links");
    await serial(async () => {
      const links = (await chrome.storage.local.get(LINKS))[LINKS] || {};
      for (const [key, row] of Object.entries(links))
        if (Date.now() - row.at > LINK_TTL) delete links[key];
      for (const row of msg.links) {
        if (
          !["intern", "newgrad"].includes(row.kind) ||
          !/^[a-f0-9]{24}$/.test(row.jobId || "")
        )
          continue;
        let keys;
        try {
          keys = await linkKeys(safeUrl(row.url));
        } catch {
          continue;
        }
        for (const key of keys) {
          const old = links[key];
          // The same posting listed in both pools needs a manual choice. A
          // repeat of the same job/kind (every board refresh) stays unambiguous.
          const conflict = !!old && (old.ambiguous || old.kind !== row.kind);
          links[key] = {
            jobId: row.jobId,
            kind: row.kind,
            ambiguous: conflict,
            at: Date.now(),
          };
        }
      }
      const recent = Object.entries(links)
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, 8000);
      await chrome.storage.local.set({ [LINKS]: Object.fromEntries(recent) });
    });
    // Cache refresh is independent: an offline server cannot break links.
    void JobsManagementSync.profiles().catch(() => {});
    return { ok: true };
  }
  async function openBatch({ links }, sender, keeper = undefined) {
    const windowId = sender.tab?.windowId;
    if (
      sender.frameId !== 0 ||
      !Number.isInteger(windowId) ||
      !Array.isArray(links) ||
      !links.length ||
      links.length > 50 ||
      !["newgrad", "intern"].includes(links[0]?.kind)
    )
      throw Error("Invalid batch");
    const rows = links.map(({ jobId, kind, url }) => {
      if (kind !== links[0].kind || !/^[a-f0-9]{24}$/.test(jobId))
        throw Error("Invalid job");
      return { jobId, kind, url: safeUrl(url) };
    });
    // Verify the sender and publish the same Profile hints as single
    // links before any destination can start loading.
    await register({ links: rows }, sender);
    const existing = await chrome.tabs.query({ windowId });
    const urls = new Set(existing.map((tab) => tab.pendingUrl || tab.url));
    // Workday locale, tracking and step URLs all identify the same requisition.
    const workdayKey = (url) => {
      const key = JobsJobMatch.key(url);
      return key && JSON.parse(key)[1] === "workday" ? key : undefined;
    };
    const postings = new Set([...urls].map(workdayKey).filter(Boolean));
    const opened = [],
      skipped = [],
      seen = new Set();
    const untried = [];
    for (const { jobId, url } of rows) {
      if (keeper && !keeper.current()) {
        untried.push(jobId);
        continue;
      }
      if (seen.has(jobId)) continue;
      seen.add(jobId);
      const posting = workdayKey(url);
      if (
        urls.has(url) ||
        (posting && postings.has(posting)) ||
        keeper?.known.has(jobId)
      ) {
        skipped.push(jobId);
        continue;
      }
      let tabId;
      try {
        tabId = await openJobsTab(windowId, url);
      } catch {
        continue;
      }
      opened.push(jobId);
      urls.add(url);
      if (posting) postings.add(posting);
      if (keeper) await keeper.track(tabId, jobId);
    }
    return { opened, skipped, untried };
  }
  async function websiteLink(url) {
    let keys;
    try {
      keys = await linkKeys(safeUrl(url));
    } catch {
      return null;
    }
    await queue;
    const links = (await chrome.storage.local.get(LINKS))[LINKS] || {};
    // The exact link is the strongest evidence; the job identity covers its
    // redirects, locale prefixes and application steps.
    const row = keys
      .map((key) => links[key])
      .find((row) => row && Date.now() - row.at <= LINK_TTL);
    if (!row) return null;
    return row;
  }
  const same = (a, b) => JobsManagementModel.same(a, b);
  async function latest(id, operation = undefined) {
    const epoch = JobsPrivateSession.epoch;
    // Share only an outstanding read. The next filling round after it settles
    // checks the server again, and a replacement connection never joins it.
    const key = epoch + ":" + id;
    if (!pendingProfileReads.has(key)) {
      const request = JobsRequests.profileRequest({
        path: "/api/extension/profiles/" + encodeURIComponent(id),
        method: "GET",
      }).finally(() => pendingProfileReads.delete(key));
      pendingProfileReads.set(key, request);
    }
    let record;
    try {
      record = await pendingProfileReads.get(key);
    } catch {
      throw Error("无法获取最新 Profile，已暂停填写；请检查连接后重试");
    }
    JobsPrivateSession.assertCurrent(epoch);
    if (record?.id !== id || !record.profile || !record.last_sync)
      throw Error("本页 Profile 已删除或不可用，请重新选择资料");
    recordEpoch.set(record, epoch);
    operation?.verifiedRecords.add(record);
    return record;
  }
  async function fresh(sender, { begin = false, remote = false } = {}) {
    const id = sender.tab?.id;
    if (id === undefined) return null;
    return inTab(id, async () => {
      operations.get(id).newRound = begin;
      const value = await ensureTab(sender, begin);
      if (!value) return null;
      // Only a record fetched and synchronized in this operation is fresh.
      // Inheriting a parent's binding still requires a current server read.
      if (begin && operations.get(id)?.freshlyBound) return value;
      const readLatest = async () => {
        try {
          return await latest(value.id, operations.get(id));
        } catch (error) {
          const { lastSync, ...unverified } = value;
          assertTab(id);
          await JobsPrivateSession.commit(
            operations.get(id)?.epoch ?? JobsPrivateSession.epoch,
            { ["profile_" + id]: unverified },
          );
          throw error;
        }
      };
      if (begin) {
        const record = await readLatest();
        const meta = await metadata(id);
        const current = await bind(
          id,
          record,
          meta?.websiteJobId,
          value.selectionSource,
        );
        await remember(await chrome.tabs.get(id), current, meta?.websiteJobId);
        return current;
      }
      if (!value.lastSync)
        throw Error("本页资料尚未核对最新版本，请重新开始填写");
      const list =
        (await profileData(["jobsProfilesList"])).jobsProfilesList || [];
      const summary = list.find((row) => row.id === value.id);
      const record = remote ? await readLatest() : null;
      if (
        (record &&
          (record.last_sync !== value.lastSync ||
            !same(record.profile, value.profile))) ||
        (!remote && summary?.last_sync > value.lastSync)
      )
        throw Error(
          "Profile 已更新，已停止使用旧答案；已填内容保留，请重新开始填写",
        );
      return value;
    });
  }
  async function context(sender, message = {}) {
    const value = await fresh(sender, {
      begin: message.refresh === true,
      remote: message.verify === true,
    });
    return value
      ? {
          tabId: sender.tab.id,
          id: value.id,
          profile: value.profile,
          profileName: value.profileName,
          revision: value.lastSync,
          resumeRef: value.resumeRef,
          transcriptRef: value.transcriptRef,
        }
      : null;
  }
  async function select(id, record, expectedUrl) {
    JobsPrivateSession.assertCurrent(
      recordEpoch.get(record) ?? JobsPrivateSession.epoch,
    );
    return inTab(id, async () => {
      const tab = await chrome.tabs.get(id);
      if (!tab) throw Error("申请标签页已关闭，请重新打开岗位");
      if (expectedUrl !== undefined && tab.url !== expectedUrl)
        throw Error("页面已跳转，请重新打开小窗再切换");
      const meta = await metadata(id);
      const value = await bind(
        id,
        record,
        meta?.websiteJobId,
        "manual",
        (await linkedReceiptSource(id, tab.url)) || tab.url,
      );
      await remember(tab, value, meta?.websiteJobId);
      return value;
    });
  }
  const candidate = async (tab) =>
    !!(
      (await selected(tab.id)) ||
      (await websiteLink(
        tab.url === "about:blank" ? tab.pendingUrl : tab.url || tab.pendingUrl,
      ).catch(() => null))
    );
  async function releasePage(id) {
    tabRevisions.set(id, (tabRevisions.get(id) || 0) + 1);
    await JobsPrivateSession.commit(JobsPrivateSession.epoch, {}, [
      "profile_" + id,
    ]);
    await JobsManagementSync.release?.();
  }
  // One bounded read for the legacy group migration. Look up only known
  // Jobs launches, and reuse the same posting identity as the Profile binder.
  async function groupIdentities(tabs) {
    if (!tabs.length) return {};
    await queue;
    const data = await chrome.storage.local.get([LINKS, RECOVERY]);
    const links = data[LINKS] || {};
    const identities = {};
    for (const tab of tabs) {
      const url = tab.pendingUrl || tab.url;
      if (!url || !/^https?:/.test(url)) continue;
      const old = data[RECOVERY]?.[tab.id];
      if (old?.websiteJobId && old.urls?.includes(await urlKey(url))) {
        identities[tab.id] = old.websiteJobId;
        continue;
      }
      const keys = await linkKeys(url);
      const match = keys
        .map((key) => links[key])
        .find(
          (row) => row && !row.ambiguous && Date.now() - row.at <= LINK_TTL,
        );
      if (match) identities[tab.id] = match.jobId;
    }
    return identities;
  }
  JobsTabProfiles = {
    groupIdentities,
    openBatch,
    rememberResolution,
    ensure,
    context,
    selected,
    selectedForPosting,
    bind,
    select,
    candidate,
    releasePage,
    verify: (sender) => fresh(sender, { remote: true }),
  };
  async function popup(msg, sender) {
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      sender.url !== chrome.runtime.getURL("popup.html")
    )
      throw Error("Invalid popup");
    if (!["read", "select"].includes(msg.action))
      throw Error("Invalid profile action");

    const tab = Number.isInteger(msg.tabId)
      ? await chrome.tabs.get(msg.tabId).catch(() => null)
      : null;
    if (msg.action === "select") {
      if (!["intern", "newgrad"].includes(msg.kind))
        throw Error("Invalid profile choice");
      if (tab && tab.url !== msg.url)
        throw Error("页面已跳转，请重新打开小窗再切换");
      await JobsManagementSync.profiles();
    }
    // Profile matching belongs to the job link, even when this site has no
    // filling adapter or the extension was reloaded after the tab opened.
    // Reuse the shared resolver without starting a fill or binding a default.
    if (
      tab &&
      /^https?:/.test(tab.url || "") &&
      new URL(tab.url).origin !== ORIGIN
    )
      await ensure({ tab }, false);
    const data = await profileData(["jobsProfilesList", "jobsKindProfiles"]);
    const map = JobsManagementModel.mappings(
      data.jobsProfilesList || [],
      data.jobsKindProfiles,
    );
    if (msg.action === "select") {
      const chosenId = map[msg.kind];
      if (!chosenId) throw Error("未找到对应档案，请到投递管理检查");
      // A choice made on an application belongs to that tab. Choosing on the
      // Jobs board or a browser page changes the fallback for future jobs.
      if (
        tab &&
        /^https?:/.test(tab.url || "") &&
        new URL(tab.url).origin !== ORIGIN
      ) {
        await select(tab.id, await latest(chosenId), msg.url);
      } else {
        await chrome.storage.local.set({
          [MANUAL_DEFAULT]: { id: chosenId, at: Date.now() },
        });
      }
    }
    const current = tab ? await selected(tab.id) : null;
    const fallback = /** @type {{id:string,at:number} | undefined} */ (
      (await chrome.storage.local.get(MANUAL_DEFAULT))[MANUAL_DEFAULT]
    );
    const currentId = current?.id || fallback?.id;
    const kind = Object.keys(map).find((kind) => map[kind] === currentId);
    const source = current?.selectionSource || "manual";
    return {
      available: true,
      bound: !!current,
      tabId: tab?.id,
      url: tab?.url,
      kind: kind || null,
      profileName:
        data.jobsProfilesList?.find((row) => row.id === currentId)
          ?.profileName || "",
      source,
      ...(current
        ? {
            resume: {
              fileName: current.profile?.resumeData?.fileName || "",
              uploadedAt: current.profile?.resumeData?.dateUploaded || "",
            },
            profileUpdatedAt: current.lastSync || "",
          }
        : {}),
      settings: effectiveAutofillSettings(
        await chrome.storage.local.get(["settings", "autofillEnabled"]),
      ),
      choices: {
        intern: !!map.intern,
        newgrad: !!map.newgrad,
      },
    };
  }
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (
      ![
        "jobs:site-links",
        "jobs:open-batch",
        "jobs:tab-profile",
        "jobs:popup-profile",
      ].includes(msg?.type)
    )
      return;
    if (sender.id !== chrome.runtime.id) {
      reply({ error: "Invalid caller" });
      return;
    }
    (msg.type === "jobs:site-links"
      ? register(msg, sender)
      : msg.type === "jobs:open-batch"
        ? openBatch(msg, sender)
        : msg.type === "jobs:popup-profile"
          ? popup(msg, sender)
          : context(sender, msg)
    ).then(
      (data) => reply({ data }),
      (error) => reply({ error: error.message }),
    );
    return true;
  });
  // Capture Apply child tabs while their opener still exists, including a
  // child that starts at about:blank. An explicit website launch binds last.
  chrome.tabs.onCreated.addListener((tab) => {
    if (
      tab.url === "about:blank" &&
      !tab.pendingUrl &&
      tab.openerTabId !== undefined
    ) {
      // Capture the opener identity at creation, before its onRemoved event
      // releases facts. The child owns this temporary snapshot only until bind.
      const opening = JobsPrivateSession.readTab(tab.openerTabId);
      return inTab(tab.id, async () => {
        if (!(await selected(tab.id))) await inherit(tab, await opening);
      }).catch(() => {});
    }
    return candidate(tab)
      .then((active) =>
        active ? ensure({ tab, url: tab.url }, false) : undefined,
      )
      .catch(() => {});
  });
  // A Career Site Builder HTTP redirect can replace the public posting
  // number before the first tab URL commits. Only the observed navigation
  // connects the two IDs. Never infer an alias from a slug or company.
  const redirects = new Map();
  chrome.webRequest?.onBeforeRedirect.addListener(
    ({ tabId, method, statusCode, url, redirectUrl }) => {
      if (
        tabId < 0 ||
        method !== "GET" ||
        ![301, 302, 303, 307, 308].includes(statusCode)
      )
        return;
      const from = successFactorsPosting.exec(url);
      const to = successFactorsPosting.exec(redirectUrl);
      if (
        !from ||
        !to?.[2] ||
        from[1] === to[1] ||
        !successFactorsPostingHint(redirectUrl)
      )
        return;
      const origin = new URL(url);
      const target = new URL(redirectUrl);
      if (
        origin.origin !== target.origin ||
        origin.searchParams.get("company") !==
          target.searchParams.get("company") ||
        origin.username ||
        origin.password
      )
        return;
      redirects.set(tabId, {
        source: url,
        target: redirectUrl,
        at: Date.now(),
      });
    },
    { urls: ["https://*/job/*"], types: ["main_frame"] },
  );
  chrome.tabs.onUpdated.addListener((id, change, tab) => {
    const pending = redirects.get(id);
    const redirect =
      pending &&
      pending.target === change.url &&
      Date.now() - pending.at < 30000
        ? pending
        : undefined;
    if (change.url) redirects.delete(id);
    if (change.url)
      return inTab(id, async () => {
        if (!redirect && !(await candidate(tab))) return;
        const value = await ensureTab({ tab }, false, "", redirect);
        if (value) {
          const meta = await metadata(id);
          await remember(tab, value, meta?.websiteJobId);
        }
      }).catch(() => {});
  });
  chrome.tabs.onRemoved.addListener((id, info) => {
    redirects.delete(id);
    return releasePage(id)
      .then(() =>
        serial(async () => {
          // Browser shutdown also emits onRemoved. Keep the recovery snapshot then.
          if (!info?.isWindowClosing) {
            const saved =
              (await chrome.storage.local.get(RECOVERY))[RECOVERY] || {};
            delete saved[id];
            await chrome.storage.local.set({ [RECOVERY]: saved });
          }
          await chrome.storage.session.remove([
            "job_" + id,
            "job_company_" + id,
            "jobsTabBinding:" + id,
            "profile_" + id,
            "jobsResponseTab:" + id,
            "jobsTabSubmit:" + id,
            "jobsReceiptContext:" + id,
          ]);
        }),
      )
      .catch(() => {});
  });
}
