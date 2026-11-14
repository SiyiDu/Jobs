import { embeddedPosting } from "./embedded-posting.js";
import { effectiveAutofillSettings } from "./autofill-settings.js";
import { JobsPrivateSession } from "./private-session.js";
import { JobsBrand } from "./brand.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsManagementModel } from "./management-model.js";
import { JobsManagementSync } from "./management-sync.js";
import { JobsSync } from "./sync.js";
import { JobsRemovalBackground } from "./removal-background.js";
import { readPanelRecord } from "./panel-state.js";
import {
  applicationActive,
  applicationPaused,
  applicationRun,
} from "./application-run.js";
/** @typedef {import('../../../../services/jobs-radar/web/src/manage/profile-types').Profile} Profile */
/** @typedef {{id:string, profile:Profile, last_sync?:string}} ProfileRecord */
/** @typedef {{id:string, profile:Profile, profileName:string, selectionSource:string, timestamp:string, lastSync?:string, resumeRef?:string}} TabProfile */
/** @typedef {{websiteJobId?:string, at:number, jobKey?:string, companyKey?:string, posting?:string, inherited?:boolean}} TabBinding */
/** @typedef {{jobsProfilesList?:Array<{id:string,profileName:string,tag?:string|null,isDefault?:boolean,last_sync?:string}>, jobsKindProfiles?:Partial<Record<'intern'|'newgrad',string>>, jobsProfileChoices?:Record<string,string>}} ProfileState */
/** @typedef {{jobId:string, kind:'intern'|'newgrad'|null, ambiguous?:boolean, profileId?:string, launched?:boolean, launchedKind?:'intern'|'newgrad'}} JobLink */
export var JobsTabProfiles;
let initialized = false;
export function initializeTabProfiles() {
  if (initialized) return;
  initialized = true;
  (() => {
    // Website links outlive an extension reload (local, not session storage) and
    // are indexed by both the exact link and its job identity, so a redirect or
    // application step of the same posting still finds the employment kind.
    const ORIGIN = JobsBrand.origin,
      RECOVERY = "jobsTabProfileRecoveryV2",
      LINKS = "jobsWebsiteLinksV2",
      LINK_TTL = 14 * 86400000;
    // A job without a Profile of its own waits for the person's choice.
    const CHOOSE = "请先在侧栏选择资料";
    // How long the run gate waits to learn whether the page needs a choice,
    // and how long a decision that came later stands for the page it woke.
    const CHOICE_WAIT = 1500,
      LATE_DECISION = 60000;
    // The retired fallback Profile for pages of unknown kind.
    void Promise.resolve()
      .then(() => chrome.storage.local.remove("jobsManualProfileDefault"))
      .catch(() => {});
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
    const recordEpoch = new WeakMap();
    let queue = Promise.resolve();
    const tabQueues = new Map();
    const tabRevisions = new Map();
    const operations = new Map();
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
    const digestOf = async (key) => {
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
    const jobDigest = (value) => digestOf(JobsJobMatch?.key(value));
    // The posting the page names, the identity that ends one application and
    // starts another (application-run.js; a receipt names the posting it
    // confirms).
    const postingDigest = (value) => digestOf(JobsJobMatch?.posting?.(value));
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
    /** @param {number} id @param {ProfileRecord} record
     * @param {TabBinding} [carried] the opener's binding a child inherits */
    async function bind(
      id,
      record,
      websiteJobId,
      selectionSource = "default",
      url = undefined,
      carried = undefined,
      inherited = false,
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
      // The application the binding belongs to: its employer and posting. A
      // child that has not reached a page yet carries its opener's.
      const companyKey = url
        ? JobsJobMatch.companyFromKey(JobsJobMatch.key(url)) ||
          carried?.companyKey ||
          ""
        : prior?.companyKey || "";
      const posting = url
        ? (await postingDigest(url)) || carried?.posting
        : prior?.posting;
      // A child that inherited a choice its opener made where no posting or
      // listed job was named (inherit) keeps that mark until its own choice.
      const copied = url ? inherited : !!prior?.inherited;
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
            companyKey,
            ...(posting ? { posting } : {}),
            ...(copied ? { inherited: true } : {}),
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
    // The Profile a job uses without asking (JobsManagementModel.profileFor);
    // null when the person chooses. A miss refreshes the Profile list once.
    /** @param {JobLink|null} job */
    async function pickId(job, refresh = true) {
      const read = async () => {
        const data = await profileData([
          "jobsProfilesList",
          "jobsKindProfiles",
          "jobsProfileChoices",
        ]);
        return JobsManagementModel.profileFor(data.jobsProfilesList || [], {
          kind: job && !job.ambiguous ? job.kind : null,
          linked: job?.launched ? job.profileId : undefined,
          // The pool the person opened the link from (a job in both pools).
          linkedKind: job?.launched ? job.launchedKind || null : null,
          jobId: job?.jobId,
          choices: data.jobsProfileChoices,
          explicit: data.jobsKindProfiles,
        });
      };
      let id = await read();
      if (!id && refresh) {
        await JobsManagementSync.profiles();
        id = await read();
      }
      return id;
    }
    /** @param {JobLink|null} job */
    async function pick(job, operation) {
      const id = await pickId(job);
      return id ? latest(id, operation) : null;
    }
    /** @returns {JobLink} */
    const listedJob = (reply) => ({
      jobId: reply.job_id,
      kind: reply.kinds.length === 1 ? reply.kinds[0] : null,
      ambiguous: reply.kinds.length !== 1,
    });
    // The listed job a page belongs to: the website link the person opened,
    // corrected by the server's match for the page or its embedded posting.
    // `hint` names the job the page is expected to belong to (an Apply
    // child's opener's), so a posting listed under several jobs names it.
    async function jobFor(sender, url, hint = undefined) {
      let website = await websiteLink(url);
      const embedded = await embeddedPosting(sender);
      const expected = website?.jobId || hint;
      const authoritative = embedded
        ? await remoteJob(embedded.url, expected, embedded.sourceUrl)
        : await remoteJob(url, expected);
      if (authoritative)
        website = {
          // The opened link's Profile still applies to the same job.
          ...(website?.jobId === authoritative.job_id ? website : {}),
          ...listedJob(authoritative),
        };
      return website;
    }
    // Pages opened outside the website (agent tools, bookmarks, after an
    // extension reload) ask the server which listed job they belong to. One
    // lookup per job identity; an offline server simply leaves them unresolved.
    async function remoteJob(url, hint, sourceUrl = undefined) {
      const epoch = JobsPrivateSession.epoch;
      const digest = await jobDigest(url);
      if (!digest || !JobsSync?.resolveJob) return null;
      const key = digest + (sourceUrl || "");
      const cached = resolved.get(key);
      if (cached?.epoch === epoch && Date.now() - cached.at < 600000) {
        // A reply remembered for another hint (or none) names the job this
        // hint would get from the server: the hint when the posting is listed
        // under it, else, for a posting matched by its URL, the first job.
        const value = cached.value,
          ids = Array.isArray(value.job_ids) ? value.job_ids : null;
        if (!hint || value.job_id === hint) return value;
        if (ids?.includes(hint)) return { ...value, job_id: hint };
        if (ids?.length && value.matched_by === "url")
          return { ...value, job_id: ids[0] };
      }
      let value = null;
      try {
        const reply = await JobsSync.resolveJob(url, hint, { sourceUrl });
        if (
          reply?.state === "matched" &&
          /^[a-f0-9]{24}$/.test(reply.job_id || "")
        )
          value = reply;
      } catch {}
      // A failed/offline lookup must not hide a later match for ten minutes.
      JobsPrivateSession.assertCurrent(epoch);
      if (value) resolved.set(key, { at: Date.now(), value, epoch });
      return value;
    }
    async function rememberResolution(url, value, epoch) {
      if (
        value?.state !== "matched" ||
        !/^[a-f0-9]{24}$/.test(value.job_id || "") ||
        !Array.isArray(value.kinds)
      )
        return;
      const key = await jobDigest(url);
      JobsPrivateSession.assertCurrent(epoch);
      if (key) resolved.set(key, { at: Date.now(), value, epoch });
    }
    async function remember(tab, value, websiteJobId) {
      if (!tab?.url || !/^https?:/.test(tab.url)) return;
      await serial(async () => {
        const saved =
          (await chrome.storage.local.get(RECOVERY))[RECOVERY] || {};
        const old = saved[tab.id];
        // Chrome can reuse numeric tab IDs after a browser restart. Only extend
        // the URL history belonging to this exact binding snapshot.
        const same =
          old?.timestamp === value.timestamp &&
          old?.id === value.id &&
          old?.websiteJobId === websiteJobId;
        const key = await urlKey(tab.url);
        const urls = [...new Set([...(same ? old.urls || [] : []), key])].slice(
          -20,
        );
        // The visited pages that name no posting (sign-in, account), shared
        // by every application of their site; a row an older build began
        // has no such list.
        const shared =
          !same || Array.isArray(old.shared)
            ? [
                ...new Set([
                  ...(same ? old.shared : []),
                  ...((await postingDigest(tab.url)) ? [] : [key]),
                ]),
              ].filter((url) => urls.includes(url))
            : undefined;
        const { profile, ...identity } = value;
        saved[tab.id] = {
          ...identity,
          websiteJobId,
          urls,
          ...(shared ? { shared } : {}),
          at: Date.now(),
        };
        // Keep recovery identities for seven days; full facts are never persisted.
        for (const [key, row] of Object.entries(saved)) {
          if (Date.now() - row.at > 7 * 86400000) delete saved[key];
          else delete row.profile;
        }
        await chrome.storage.local.set({ [RECOVERY]: saved });
      });
    }
    // The tab's application ended (ensureTab dropped its binding): the shared
    // pages it visited no longer name it, so they recover nothing; the
    // postings it named still do. A row an older build began is retired.
    async function retire(id) {
      await serial(async () => {
        const saved =
          (await chrome.storage.local.get(RECOVERY))[RECOVERY] || {};
        const row = saved[id];
        if (!row) return;
        const urls = Array.isArray(row.shared)
          ? (row.urls || []).filter((url) => !row.shared.includes(url))
          : [];
        if (urls.length) saved[id] = { ...row, urls, shared: [] };
        else delete saved[id];
        await chrome.storage.local.set({ [RECOVERY]: saved });
      });
    }
    async function ensure(sender, bindDefault = true) {
      const id = sender.tab?.id;
      if (id === undefined) return null;
      return inTab(id, () => ensureTab(sender, bindDefault));
    }
    // The page a frame reports: its URL, its identity (key), the employer
    // and posting it names, and the listed job it belongs to, which is asked
    // of the website's links and the server once, when a decision needs it.
    async function pageOf(sender, tab) {
      const url =
        tab.url === "about:blank" ? tab.pendingUrl : tab.url || tab.pendingUrl;
      /** @type {Promise<JobLink|null>|undefined} */
      let lookup;
      return {
        url,
        key: await jobDigest(url),
        company: JobsJobMatch.companyFromKey(JobsJobMatch.key(url)),
        posting: await postingDigest(url),
        /** @param {string} [hint] */
        job: (hint = undefined) => (lookup ??= jobFor(sender, url, hint)),
      };
    }
    // Whether a binding still belongs to the application on this page
    // (application-run.js): the same employer, and the same posting unless the
    // page names none (sign-in, account and step pages) or the server matches
    // it (`job`) to the bound listed job.
    function sameApplication(binding, page, job) {
      if (
        page.company &&
        binding?.companyKey &&
        page.company !== binding.companyKey
      )
        return false;
      if (page.posting && binding?.posting && page.posting !== binding.posting)
        return !!job && job.jobId === binding.websiteJobId;
      return true;
    }
    // The page a binding was made on, or its posting: what was decided there
    // holds without asking anyone again.
    const samePage = (binding, page) =>
      (!!binding?.jobKey && binding.jobKey === page.key) ||
      (!!binding?.posting && binding.posting === page.posting);
    // The tag of a Profile carried from another posting when only one tag is
    // in use, and that tag's default; null while both tags are in use.
    async function onlyTag(refresh) {
      const fallback = await pickId(null, refresh);
      if (!fallback) return null;
      const rows = JobsManagementModel.tagged(
        (await profileData(["jobsProfilesList"])).jobsProfilesList || [],
      );
      const tagOf = (id) => rows.find((row) => row.id === id)?.tag || null;
      return {
        fallback,
        fits: (id) => !!tagOf(id) && tagOf(id) === tagOf(fallback),
      };
    }
    // The opener's binding an Apply child shares: the opener's own, or (when
    // it has none yet) the one its page gets. The run gate (dry) only reads
    // which Profile the opener's job would take.
    /** @param {any} tab @param {{dry:boolean, refresh:boolean, snapshot?:Record<string,any>}} [options] */
    async function openerBinding(
      tab,
      { dry, refresh, snapshot = undefined } = { dry: false, refresh: false },
    ) {
      if (tab.openerTabId === undefined || tab.openerTabId === tab.id)
        return null;
      // The opener may itself be a browser-restored tab whose content script
      // has not run yet. Recover its snapshot before inheriting it.
      const saved =
        snapshot || (await JobsPrivateSession.readTab(tab.openerTabId));
      const value = /** @type {TabProfile | undefined} */ (
        saved["profile_" + tab.openerTabId]
      );
      if (value)
        return {
          value,
          meta: /** @type {TabBinding | undefined} */ (
            saved["jobsTabBinding:" + tab.openerTabId]
          ),
        };
      const opener = await chrome.tabs.get(tab.openerTabId).catch(() => null);
      if (!opener) return null;
      const openerUrl = opener.url || opener.pendingUrl;
      // The website's board and browser pages are no application to share.
      if (
        !/^https?:/.test(openerUrl || "") ||
        new URL(openerUrl).origin === ORIGIN
      )
        return null;
      if (!dry) {
        const bound = await ensure({ tab: opener, url: openerUrl }, false);
        return bound
          ? { value: bound, meta: await metadata(tab.openerTabId) }
          : null;
      }
      const job = await jobFor(
        { tab: opener, url: openerUrl },
        openerUrl,
      ).catch(() => null);
      const id = job && (await pickId(job, refresh));
      return id
        ? {
            value: { id },
            meta: {
              websiteJobId: job.jobId,
              at: Date.now(),
              companyKey:
                JobsJobMatch.companyFromKey(JobsJobMatch.key(openerUrl)) || "",
              ...((await postingDigest(openerUrl))
                ? { posting: await postingDigest(openerUrl) }
                : {}),
            },
          }
        : null;
    }
    // What this tab's application uses, decided without changing anything,
    // in this order: (1) the person's choice for the application, which holds
    // through its frames and later lookups of its job and ends with the
    // application (another employer or posting) or their next choice; an
    // Apply child shares its opener's binding, decided there by (1)-(6);
    // then, for a page that has no binding of its application,
    // JobsManagementModel.profileFor: (2) the Profile on the website link
    // the person opened, (3) the job's own choice for that pool, (4) the
    // default of the job's kind, (5) the only tag's default; else (6) the
    // person chooses. Another posting never takes the previous posting's
    // Profile while both tags are in use. ensureTab carries the plan out;
    // needsChoice asks whether it ends at the person's choice.
    async function plan(sender, tab, page, { dry, refresh, bindDefault }) {
      const value = await selected(tab.id),
        binding = value ? await metadata(tab.id) : null;
      // (1) on the page or posting the person chose it on, without a lookup
      // the run gate would wait for (a later lookup still teaches the
      // binding its job, adopt). A choice made in this tab where no posting
      // or listed job was named (a careers or sign-in page) is kept on the
      // posting this tab reaches next, which that page cannot tell from its
      // own Apply; adopt then binds it to that posting, so the next one is
      // evaluated anew. An Apply child that inherited such a choice
      // (inherit) is evaluated on a listed posting like a child opened
      // straight on it.
      if (
        value?.selectionSource === "manual" &&
        (samePage(binding, page) ||
          (binding?.websiteJobId === undefined &&
            !binding?.posting &&
            !binding?.inherited &&
            sameApplication(binding, page, null)))
      ) {
        if (!dry) await page.job(binding?.websiteJobId);
        return { keep: value, binding };
      }
      if (value) {
        // The lookup names the bound job when the posting is listed under it.
        const job = await page.job(binding?.websiteJobId);
        // Pages the website does not list (sign-in, steps) keep the
        // application's binding; a listed job keeps only its own.
        if (
          sameApplication(binding, page, job) &&
          (!job || binding?.websiteJobId === job.jobId)
        )
          return { keep: value, binding };
      }
      const drop = !!value;
      const opener = value ? null : await openerBinding(tab, { dry, refresh });
      const job = await page.job(opener?.meta?.websiteJobId);
      const recovery = (await recovered(tab, sender)) || [];
      if (job) {
        // An Apply child of the opener's job shares its opener's binding: the
        // person's choice or the opened link's Profile was decided there.
        if (opener && opener.meta?.websiteJobId === job.jobId)
          return { inherit: opener, drop };
        // An explicit choice made in this tab for this very job survives a
        // browser restart.
        const manual = recovery.filter(
          (row) =>
            row.selectionSource === "manual" && row.websiteJobId === job.jobId,
        );
        if (new Set(manual.map((row) => row.id)).size === 1)
          return {
            drop,
            bind: {
              id: manual[0].id,
              websiteJobId: job.jobId,
              source: "manual",
            },
          };
        const id = await pickId(job, refresh);
        return id
          ? {
              drop,
              bind: { id, websiteJobId: job.jobId, source: "resolved" },
            }
          : { drop, choose: true };
      }
      // A posting the website does not list. The tab's previous posting, or
      // the opener's posting for an Apply child, carries its Profile only
      // within the same application, or when it has the only tag in use.
      const carried = value ? { value, meta: binding } : opener;
      const same = !!carried && sameApplication(carried.meta, page, job);
      if (carried && same)
        return value ? { keep: value, binding } : { inherit: opener, drop };
      // Whether only one tag is in use (and its default), asked once.
      const single =
        carried || recovery.length ? await onlyTag(refresh) : undefined;
      if (carried && single?.fits(carried.value.id))
        return value ? { keep: value, binding } : { inherit: opener, drop };
      // The journal identifies a restored page's application by a posting
      // it names. A page naming none (a sign-in or account page) is shared by
      // every application of its site: while both tags are in use only this
      // tab's own journal decides it (tab ids outlive an extension reload,
      // not a browser restart), and an application that ended retired its
      // shared pages there (retire).
      const journal =
        page.posting || single
          ? recovery
          : recovery.filter((row) => row.tabId === tab.id);
      if (journal.length) {
        const identities = new Set(
          journal.map((r) => r.id + ":" + (r.websiteJobId || "")),
        );
        // A restored page journaled under several Profiles: the person chooses.
        if (identities.size !== 1) return { drop, choose: true };
        return {
          drop,
          bind: {
            id: journal[0].id,
            websiteJobId: journal[0].websiteJobId,
            source: journal[0].selectionSource || "restored",
          },
        };
      }
      // Unknown to the website and the server: the default of the only tag
      // in use (bound only when filling); with both in use, the person chooses.
      const id =
        single === undefined ? await pickId(null, refresh) : single?.fallback;
      if (!id) return { drop, choose: true };
      return bindDefault || dry
        ? { drop, bind: { id, websiteJobId: undefined, source: "default" } }
        : { drop, none: true };
    }
    async function ensureTab(sender, bindDefault) {
      const id = sender.tab.id;
      const operation = operations.get(id);
      const tab = await chrome.tabs.get(id);
      if (!tab) throw Error("申请标签页已关闭，请重新打开岗位");
      // Read the website's optional metadata at the destination. Navigation is
      // entirely native and never waits for this Profile lookup.
      const page = await pageOf(sender, tab);
      const next = await plan(sender, tab, page, {
        dry: false,
        refresh: true,
        bindDefault,
      });
      if (next.keep) {
        await adopt(tab, next.keep, next.binding, page);
        return next.keep;
      }
      if (next.drop) {
        // The previous application's Profile does not carry over.
        assertTab(id);
        await JobsPrivateSession.commit(operation.epoch, {}, [
          "profile_" + id,
          "jobsResponseTab:" + id,
          "jobsTabBinding:" + id,
        ]);
        await retire(id);
      }
      if (next.inherit) return inherit(tab, next.inherit);
      if (next.choose) {
        // Only filling needs a Profile; observing the page waits for the choice.
        if (!bindDefault) return null;
        throw Error(CHOOSE);
      }
      if (!next.bind) return null;
      const record = await latest(next.bind.id, operation);
      const value = await bind(
        id,
        record,
        next.bind.websiteJobId,
        next.bind.source,
        page.url,
      );
      await remember(tab, value, next.bind.websiteJobId);
      return value;
    }
    // A kept binding learns what its application revealed since: the listed
    // job a choice made before the lookup succeeded belongs to, and the
    // employer and posting a binding made on a sign-in or careers page
    // reached.
    async function adopt(tab, value, binding, page) {
      if (!binding) return;
      const job = await page.job(binding.websiteJobId);
      const update = {
        ...(binding.websiteJobId === undefined && job
          ? { websiteJobId: job.jobId }
          : {}),
        ...(!binding.companyKey && page.company
          ? { companyKey: page.company }
          : {}),
        ...(!binding.posting && page.posting ? { posting: page.posting } : {}),
      };
      if (!Object.keys(update).length) return;
      assertTab(tab.id);
      await JobsPrivateSession.commit(
        operations.get(tab.id)?.epoch ?? JobsPrivateSession.epoch,
        { ["jobsTabBinding:" + tab.id]: { ...binding, ...update } },
      );
      if (update.websiteJobId) await remember(tab, value, update.websiteJobId);
    }
    // Browser-restored tabs: the journal of URLs each binding visited (digests only).
    async function recovered(tab, sender) {
      let key;
      try {
        key = await urlKey(tab.url || sender.url);
      } catch {
        return null;
      }
      const rows = [];
      for (const [tabId, row] of Object.entries(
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
            rows.push({ ...row, tabId: Number(tabId) });
            break;
          }
        }
      }
      return rows;
    }
    // An Apply child shares its opener's binding (see plan). One the opener's
    // page named no posting or listed job for (a careers page) is marked
    // inherited: the child keeps it on pages that name no listed job, and a
    // listed posting it reaches is evaluated as for a child opened on it,
    // unlike a choice made in this tab, which holds on the next posting.
    async function inherit(tab, opener) {
      const { value: parent, meta } = opener;
      const value = await bind(
        tab.id,
        {
          id: parent.id,
          profile: parent.profile,
          last_sync: parent.lastSync,
        },
        meta?.websiteJobId,
        parent.selectionSource || "inherited",
        tab.url || tab.pendingUrl,
        meta,
        meta?.websiteJobId === undefined && !meta?.posting,
      );
      await remember(tab, value, meta?.websiteJobId);
      return value;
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
          // The Profile the board shows on the link; it applies once the
          // person opens that link (launched), and follows later changes on
          // the board it was opened from (改用资料), never another pool's board.
          const profileId =
            typeof row.profileId === "string" &&
            /^[\w-]{1,64}$/.test(row.profileId)
              ? row.profileId
              : undefined;
          for (const key of keys) {
            const old = links[key];
            // The same posting listed in both pools needs a manual choice. A
            // repeat of the same job/kind (every board refresh) stays unambiguous.
            const conflict = !!old && (old.ambiguous || old.kind !== row.kind);
            const click = row.launched === true;
            const carried =
              !click && !!old?.launched && old.jobId === row.jobId;
            const launchedKind = click
              ? row.kind
              : carried
                ? old.launchedKind || (!old.ambiguous ? old.kind : undefined)
                : undefined;
            // Another pool's board shows its own Profile for the same posting.
            const linkedProfile =
              carried && launchedKind && launchedKind !== row.kind
                ? old.profileId
                : profileId;
            links[key] = {
              jobId: row.jobId,
              kind: row.kind,
              ambiguous: conflict,
              at: Date.now(),
              ...(linkedProfile ? { profileId: linkedProfile } : {}),
              ...(click || carried ? { launched: true } : {}),
              ...(launchedKind ? { launchedKind } : {}),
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
      let record;
      try {
        record = await JobsSync.profileRequest({
          path: "/api/extension/profiles/" + encodeURIComponent(id),
          method: "GET",
        });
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
          await remember(
            await chrome.tabs.get(id),
            current,
            meta?.websiteJobId,
          );
          return current;
        }
        if (!value.lastSync)
          throw Error("本页资料尚未核对最新版本，请重新开始填写");
        const list =
          (await profileData(["jobsProfilesList"])).jobsProfilesList || [];
        const summary = list.find((row) => row.id === value.id);
        const record = remote ? await readLatest() : null;
        if (
          (record && !same(record.profile, value.profile)) ||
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
      const removal = await JobsRemovalBackground?.removalState(
        sender.tab?.url || sender.url,
        false,
        true,
      );
      if (removal?.removed) throw Error("岗位已移除，已停止填写");
      return value
        ? {
            tabId: sender.tab.id,
            id: value.id,
            profile: value.profile,
            profileName: value.profileName,
            revision: value.lastSync,
            resumeRef: value.resumeRef,
          }
        : null;
    }
    // A manual choice for this tab; jobId names the listed job of a page that
    // had no binding yet, so the choice stays with that job.
    async function select(id, record, expectedUrl, jobId = undefined) {
      JobsPrivateSession.assertCurrent(
        recordEpoch.get(record) ?? JobsPrivateSession.epoch,
      );
      return inTab(id, async () => {
        const tab = await chrome.tabs.get(id);
        if (!tab) throw Error("申请标签页已关闭，请重新打开岗位");
        if (expectedUrl !== undefined && tab.url !== expectedUrl)
          throw Error("页面已跳转，请重新打开小窗再切换");
        // A new choice within the application keeps the application it belongs
        // to: on a page naming no employer or posting (sign-in, account), the
        // bound posting's.
        const prior = await metadata(id);
        const page = await pageOf({ tab }, tab);
        const own =
          prior && sameApplication(prior, page, jobId ? { jobId } : null)
            ? prior
            : undefined;
        const websiteJobId = jobId ?? own?.websiteJobId;
        const value = await bind(
          id,
          record,
          websiteJobId,
          "manual",
          tab.url,
          own,
        );
        await remember(tab, value, websiteJobId);
        return value;
      });
    }
    const candidate = async (tab) =>
      !!(
        (await selected(tab.id)) ||
        (await websiteLink(
          tab.url === "about:blank"
            ? tab.pendingUrl
            : tab.url || tab.pendingUrl,
        ).catch(() => null))
      );
    async function releasePage(id) {
      tabRevisions.set(id, (tabRevisions.get(id) || 0) + 1);
      await JobsPrivateSession.commit(JobsPrivateSession.epoch, {}, [
        "profile_" + id,
      ]);
      await JobsManagementSync.release?.();
    }
    // Gate decisions that came after the gate stopped waiting, by the tab and
    // frame page each was made for, with when. The page it wakes reads it.
    /** @type {Map<string, number>} */
    const lateDecisions = new Map();
    // Whether this page can fill only after the person chooses a Profile:
    // the same plan ensureTab carries out, read in the tab's turn (so a
    // binding of the tab's previous application does not count) from the
    // cached Profile list (refreshing only an empty one). A plan that is not
    // ready within a short time, or fails, also waits for the choice; when it
    // is ready later and needs none, the page is told, as after a choice, and
    // that decision answers its next gate without asking the server again.
    async function needsChoice(sender) {
      const id = sender.tab?.id;
      if (id === undefined) return false;
      const page = JSON.stringify([id, sender.tab.url || "", sender.url || ""]);
      if (Date.now() - (lateDecisions.get(page) ?? -Infinity) < LATE_DECISION)
        return false;
      const decide = inTab(id, async () => {
        const tab = await chrome.tabs.get(id);
        if (!tab) return false;
        const cached = !!(await profileData(["jobsProfilesList"]))
          .jobsProfilesList?.length;
        const next = await plan(sender, tab, await pageOf(sender, tab), {
          dry: true,
          refresh: !cached,
          bindDefault: true,
        });
        return !!next.choose;
      }).catch(() => true);
      let timer,
        late = false;
      const choose = await Promise.race([
        decide,
        new Promise((resolve) => {
          timer = setTimeout(() => {
            late = true;
            resolve(true);
          }, CHOICE_WAIT);
        }),
      ]).finally(() => clearTimeout(timer));
      if (late)
        void decide.then((later) => {
          if (later) return;
          for (const [key, at] of lateDecisions)
            if (Date.now() - at >= LATE_DECISION) lateDecisions.delete(key);
          lateDecisions.set(page, Date.now());
          return chrome.tabs
            .sendMessage(id, { type: "jobs:profile-chosen" })
            .catch(() => {});
        });
      return choose;
    }
    JobsTabProfiles = {
      rememberResolution,
      ensure,
      context,
      selected,
      bind,
      select,
      candidate,
      needsChoice,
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
      // A Profile is chosen for an application page, never for the website
      // or a browser page.
      const page =
        !!tab &&
        /^https?:/.test(tab.url || "") &&
        new URL(tab.url).origin !== ORIGIN;
      if (msg.action === "select") {
        if (!page || typeof msg.profileId !== "string")
          throw Error("Invalid profile choice");
        if (tab.url !== msg.url)
          throw Error("页面已跳转，请重新打开小窗再切换");
        await JobsManagementSync.profiles();
      }
      // Profile matching belongs to the job link, even when this site has no
      // filling adapter or the extension was reloaded after the tab opened.
      // Reuse the shared resolver without starting a fill or binding a default.
      if (page) await ensure({ tab }, false);
      const data = await profileData(["jobsProfilesList", "jobsKindProfiles"]);
      const rows = JobsManagementModel.tagged(
        data.jobsProfilesList || [],
        data.jobsKindProfiles,
      );
      // A page waiting for the person's choice (choose-profile), whether at
      // the run gate or after a started run stopped for it, has filled nothing
      // with a Profile: the choice restarts it, without stopping or pausing.
      const choosing =
        page &&
        (await readPanelRecord?.(tab.id, "status").catch(() => null))?.phase ===
          "choose-profile";
      // An application under way on this page is mid-fill; a paused one
      // already filled part of it with the bound Profile.
      const running =
        page && !choosing && !!(await applicationActive?.(tab.id));
      const paused = page && !running && !!(await applicationPaused?.(tab.id));
      const job = page
        ? await jobFor({ tab }, tab.url).catch(() => null)
        : null;
      if (msg.action === "select") {
        if (!rows.some((row) => row.id === msg.profileId))
          throw Error("未找到这份资料，请到资料页检查");
        if (running && msg.stop !== true)
          throw Error("本页正在填写，确认停止后再切换资料");
        if (paused && msg.stop !== true)
          throw Error("本页已填了一部分，确认后再切换资料");
        // The choice belongs to this tab's application; the job keeps its kind.
        if ((await selected(tab.id))?.id !== msg.profileId) {
          await select(
            tab.id,
            await latest(msg.profileId),
            msg.url,
            job?.jobId,
          );
          // The run stops (filled values stay) and waits for 继续.
          if (running) await applicationRun?.(tab.id, tab.url, "pause");
        }
        // A page waiting for this choice starts as its settings allow.
        void Promise.resolve()
          .then(() =>
            chrome.tabs.sendMessage(tab.id, { type: "jobs:profile-chosen" }),
          )
          .catch(() => {});
      }
      const current = tab ? await selected(tab.id) : null;
      const planned =
        page && !current ? await pickId(job, false).catch(() => null) : null;
      // A page already waiting for the person's choice keeps asking for it,
      // even after a Profile became available (新建资料) and this read bound
      // it: only the choice starts it.
      const waiting = choosing && msg.action !== "select";
      const shown = rows.find((row) => row.id === (current?.id || planned));
      return {
        available: true,
        page,
        bound: !!current,
        running,
        paused,
        tabId: tab?.id,
        url: tab?.url,
        // The job's own kind; a Profile choice never changes it.
        jobKind: job && !job.ambiguous ? job.kind : null,
        profileId: shown?.id || current?.id || null,
        profileName: shown?.profileName || current?.profileName || "",
        source: current?.selectionSource || (planned ? "resolved" : ""),
        needsChoice: page && (waiting || (!current && !planned)),
        options: rows.map((row) => ({
          id: row.id,
          profileName: row.profileName,
          tag: row.tag || null,
          isDefault: !!row.isDefault,
        })),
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
      };
    }
    chrome.runtime.onMessage.addListener((msg, sender, reply) => {
      if (
        !["jobs:site-links", "jobs:tab-profile", "jobs:popup-profile"].includes(
          msg?.type,
        )
      )
        return;
      if (sender.id !== chrome.runtime.id) {
        reply({ error: "Invalid caller" });
        return;
      }
      (msg.type === "jobs:site-links"
        ? register(msg, sender)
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
          if (await selected(tab.id)) return;
          const opener = await openerBinding(tab, {
            dry: false,
            refresh: true,
            snapshot: await opening,
          });
          if (opener) await inherit(tab, opener);
        }).catch(() => {});
      }
      return candidate(tab)
        .then((active) =>
          active ? ensure({ tab, url: tab.url }, false) : undefined,
        )
        .catch(() => {});
    });
    chrome.tabs.onUpdated.addListener((id, change, tab) => {
      if (change.url)
        return inTab(id, async () => {
          if (!(await candidate(tab))) return;
          const value = await ensureTab({ tab }, false);
          if (value) {
            const meta = await metadata(id);
            await remember(tab, value, meta?.websiteJobId);
          }
        }).catch(() => {});
    });
    chrome.tabs.onRemoved.addListener((id, info) => {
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
  })();
}
