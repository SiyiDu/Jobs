import { JobsPageSession } from "../../src/custom/control-content.js";
import { JobsReviewPresenter } from "../../src/custom/review-presenter.js";
import { JobsAvailability } from "../../src/custom/job-availability.js";
import { JobsAppliedStatus } from "../../src/custom/applied-status.js";
import { jobsAdapterRoutes, jobsRunAdapter } from "./routing.js";
import { jobsGetProfile } from "./shared/profiles.js";
import { jobsJobTitle, jobsReportJobTitle } from "./shared/runtime-messages.js";
import { JobsJobMatch } from "../../src/custom/job-match.js";
import { isPhase, statusText } from "../../src/custom/status-catalog.js";
import { receiptJobUrl } from "../../src/custom/application-receipts.js";
import { receiptSite } from "../../src/custom/receipt-sites.js";

const postingHeading =
  '[data-automation-id="jobPostingHeader"],[data-automation-id="jobTitleHeading"]';
const descriptionSelector =
  '[data-automation-id="jobPostingDescription"],.jobs-description,.job-description,.iCIMS_JobContent,[itemprop="description"]';
const metadataSelector = `title,h1,${postingHeading},${descriptionSelector},script[type="application/ld+json"]`;
let savedDetails = "",
  previousDetails,
  metadataSync = Promise.resolve();

// After a submission the page's outcome stays visible. An adapter closing its
// status surface (null) or a later idle report must not read as "not started".
const terminalPhases = new Set(["submitting", "confirmed", "already-applied"]);
export function lifecycle() {
  const controller = new AbortController();
  const context = {
    signal: controller.signal,
    get isInvalid() {
      return controller.signal.aborted;
    },
    abort: (reason) => controller.abort(reason),
    addEventListener: (target, type, callback, options = {}) =>
      target.addEventListener(type, callback, {
        ...options,
        signal: controller.signal,
      }),
    onInvalidated: (callback) =>
      controller.signal.addEventListener("abort", callback, { once: true }),
  };
  window.addEventListener("pagehide", () => controller.abort("pagehide"), {
    once: true,
  });
  return context;
}
export function statusPresenter(context, { canFill = true } = {}) {
  const id = crypto.randomUUID();
  let available,
    active = true,
    terminal = "",
    outcomeUrl = location.href,
    last = null,
    transport = Promise.resolve();
  const perform = async (action) => {
    if (!active || !canFill || !["draft", "refill"].includes(action))
      throw Error("当前操作不可用");
    return JobsPageSession[action]();
  };
  const publish = (text, extra = {}) => {
    last = { text, extra };
    const documentUrl = location.href;
    JobsReviewPresenter?.status?.(
      {
        id,
        text,
        canFill: canFill && !!JobsPageSession && !terminal,
        ...extra,
      },
      perform,
    );
    transport = transport
      .catch(() => {})
      .then(async () => {
        if (active)
          await chrome.runtime.sendMessage({
            type: "jobs:panel-status",
            id,
            text,
            documentUrl,
            canFill: canFill && !!JobsPageSession && !terminal,
            ...extra,
          });
      })
      .catch(() => {});
    return transport;
  };
  const listener = (message, sender, reply) => {
    if (
      message?.type === "jobs:status-refresh" &&
      active &&
      sender.id === chrome.runtime.id &&
      !sender.tab
    ) {
      Promise.resolve(relocated()).then(
        () => reply({ ok: true }),
        (error) => reply({ error: error.message }),
      );
      return true;
    }
    if (message?.type !== "jobs:status-command") return;
    if (
      !active ||
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      message.id !== id
    ) {
      reply({ error: "岗位提示已过期" });
      return;
    }
    if (["draft", "refill"].includes(message.action)) {
      perform(message.action).then(reply, (error) =>
        reply({ error: error.message }),
      );
      return true;
    }
    if (!available) {
      reply({ error: "当前操作不可用" });
      return;
    }
    if (message.action === "dismiss") {
      available.onDismiss();
      available = null;
      present("idle");
      reply({ ok: true });
    } else if (message.action === "restore" && available.canRestore) {
      Promise.resolve(available.onRestore()).then(
        () => reply({ ok: true }),
        () => reply({ error: "恢复尚未确认" }),
      );
      return true;
    } else reply({ error: "当前操作不可用" });
  };
  chrome.runtime.onMessage.addListener(listener);
  // The worker drops a tab's status when its URL changes, including SPA steps
  // such as Workday's move to Candidate Home after Submit. Re-announce it.
  const relocated = () => {
    if (active && last)
      return present(
        last.extra.phase === "message"
          ? last.text
          : last.extra.phase || current,
        { reannounce: true },
      );
  };
  window.addEventListener("jobs:locationchange", relocated);
  context.onInvalidated(() => {
    active = false;
    chrome.runtime.onMessage.removeListener(listener);
    window.removeEventListener("jobs:locationchange", relocated);
  });
  let current = "";
  const present = (value, { reannounce = false } = {}) => {
    const identity = JobsJobMatch?.key(location.href);
    if (
      identity &&
      JSON.parse(identity)[1] !== "exact" &&
      !JobsJobMatch.same(outcomeUrl, location.href)
    ) {
      terminal = "";
      outcomeUrl = location.href;
      if (reannounce) value = "preparing";
    }
    // An attempt is not a receipt. Actual activity or validation on a returned
    // form replaces its pending display; the durable duplicate guard stays put.
    if (
      terminal === "submitting" &&
      value &&
      !["idle", "preparing", "submitting"].includes(value)
    )
      terminal = "";
    if (
      terminalPhases.has(value) &&
      (!terminal || terminal === "submitting" || value === "confirmed")
    ) {
      terminal = value;
    }
    if (terminal) value = terminal;
    current = value || "";
    const known = isPhase(value);
    return publish(known ? statusText(value) : value || statusText("idle"), {
      // The phase key lets every surface group pages; text stays display-only.
      phase: known ? value : value ? "message" : "idle",
      blockers: [
        "ai-review",
        "complete-required",
        "complete-manually",
        "site-error",
        "submission-error",
      ].includes(value)
        ? JobsPageSession?.blockers?.() || []
        : [],
      ...(value === "human-verification" ? { canFill: false } : {}),
    });
  };
  present.phase = () => current;
  present.availability = (data) => {
    available = data;
    publish(data.message, { canRestore: data.canRestore, dismissible: true });
  };
  return present;
}
export function extractJob(doc = document) {
  let json;
  for (const script of doc.querySelectorAll(
    'script[type="application/ld+json"]',
  ))
    try {
      const data = JSON.parse(script.textContent);
      const rows = Array.isArray(data) ? data : data["@graph"] || [data];
      json = rows.find((row) => row["@type"] === "JobPosting");
      if (json) break;
    } catch {}
  const source =
    json?.description ||
    doc.querySelector(descriptionSelector)?.innerHTML ||
    "";
  // Parse description text without attaching content to the active document.
  const detached = doc.createElement("template");
  detached.innerHTML = source;
  const description = detached.content.textContent.replace(/\s+/g, " ").trim();
  // Like the original posting reader, a generic heading needs posting content.
  // Login, registration and question headings alone are not job metadata.
  const observedTitle =
    [
      json?.title,
      doc.querySelector(postingHeading)?.textContent,
      description ? doc.querySelector("h1")?.textContent : "",
    ]
      .map(jobsJobTitle)
      .find(Boolean) || "";
  // schema.org names the employer; display only.
  const company = json?.hiringOrganization?.name;
  return {
    title: observedTitle,
    observedTitle,
    company: typeof company === "string" ? company.trim().slice(0, 200) : "",
    identityUrl: typeof json?.url === "string" ? json.url : "",
    description: description.slice(0, 18000),
    appUrl: location.href,
  };
}
// Keep the existing local context and title-reporting paths fed by the same
// observation. Only a server acknowledgement deduplicates a title report.
async function syncJobDetails(context, requireHeading = false) {
  const task = metadataSync.then(async () => {
    if (context.isInvalid) return;
    const details = extractJob();
    if (requireHeading && !details.observedTitle) return;
    if (
      previousDetails &&
      !JobsJobMatch.same(previousDetails.appUrl, details.appUrl) &&
      previousDetails.appUrl !== details.appUrl &&
      previousDetails.title === details.title &&
      !JobsJobMatch.same(details.identityUrl, details.appUrl)
    )
      return;
    // SPA URLs can change before their old posting DOM has been replaced.
    previousDetails = details;
    const signature = JSON.stringify(details);
    if (signature !== savedDetails) {
      await send({ type: "storeJobDetails", ...details });
      if (context.isInvalid || details.appUrl !== location.href) return;
      savedDetails = signature;
    }
    if (!context.isInvalid && details.appUrl === location.href)
      void jobsReportJobTitle(details.observedTitle, details.appUrl);
  });
  metadataSync = task.catch(() => {});
  return task;
}
async function send(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (result?.error) throw Error(result.error);
  return result?.data ?? result;
}
export async function startPage(existingContext, recovery = false) {
  const route = jobsAdapterRoutes.find(
    (row) =>
      row.pattern?.test(location.href) ||
      (row.selector && document.querySelector(row.selector)),
  );
  const linkedIn =
    /(^|\.)linkedin\.com$/.test(location.hostname) &&
    location.pathname.startsWith("/jobs/");
  const context = existingContext || lifecycle();
  // A job-specific receipt takes precedence over a broad filling route. The
  // receipt observer verifies acceptance; no filling session or Profile is
  // needed to publish and restore this document's confirmed outcome.
  if (receiptJobUrl(location.href)) {
    const present = statusPresenter(context, { canFill: false });
    JobsAppliedStatus?.attach(present);
    return true;
  }
  if (!route && !linkedIn) {
    // Confirmation-only pages still own a status surface. Neither settings nor
    // a Profile/filling adapter is needed to report their observed receipt.
    if (receiptSite(location.href)) {
      JobsAppliedStatus?.attach(statusPresenter(context, { canFill: false }));
      return true;
    }
    // Recognized posting identities can report public metadata before an
    // application adapter exists. Generic URL fallbacks are not posting proof.
    const key = JobsJobMatch.key(location.href);
    if (key && JSON.parse(key)[1] !== "exact")
      await syncJobDetails(context, true).catch(() => {});
    // Keep watching for a late adapter marker; metadata does not start a form.
    return false;
  }
  const present = statusPresenter(context);
  JobsAvailability?.attach(
    present.availability,
    () =>
      !!(
        route?.pattern?.test(location.href) ||
        (route?.selector && document.querySelector(route.selector))
      ),
  );
  JobsAppliedStatus?.attach(present);
  JobsPageSession?.attachStatus?.(present);
  try {
    // A title lookup must not hold up account entry or autofill if the server
    // is slow. It has its own acknowledgement and can retry on page activity.
    void syncJobDetails(context).catch(() => {});
    // Settings and the Profile can take seconds; say so instead of leaving
    // the side panel with "no progress" until the first fill status.
    void present("preparing");
    // Status is advisory here. The final submission path independently checks
    // duplication; a slow status lookup must not delay sign-in or local filling.
    const statusUrl = location.href;
    void send({ type: "jobs:application-status", url: statusUrl })
      .then((prior) => {
        if (
          !context.isInvalid &&
          statusUrl === location.href &&
          prior?.applied
        ) {
          if (prior.confirmed) present("confirmed");
          else if (["preparing", "idle"].includes(present.phase()))
            present("submission-unconfirmed");
        }
      })
      .catch(() => {});
    const config = await send({ type: "getAutofillConfig" });
    // A receipt has no form to recover. Its read-only observer must also run
    // after extension reload, independently of whether autofill is enabled.
    if (route?.receipt?.(location.href)) {
      await route.observeReceipt(
        context,
        present,
        config?.autofillSettings?.saveApplications,
      );
      return true;
    }
    if (!config?.enabled) {
      void present("autofill-off");
      return true;
    }
    if (!route) {
      installLinkedInTracking(context);
      void present("idle");
      return true;
    }
    const options = {
      ctx: context,
      setMessage: present,
      autofillSettings: config.autofillSettings,
      accountSettings: config.accountSettings,
      getProfile: jobsGetProfile,
      jobsRecovery: recovery,
    };
    await jobsRunAdapter(route, options);
    // An adapter waiting for its form reports nothing; leave "preparing".
    if (present.phase() === "preparing") void present("idle");
  } catch (error) {
    await present(error.message);
    if (recovery) context.abort("recovery unavailable");
  }
  return true;
}
// This observer exists only in known ATS pages or explicitly registered job
// domains. It watches late framework mounts and native SPA navigation.
export function watchPage() {
  let context = lifecycle();
  let started = false,
    starting = false,
    url = location.href;
  const inspect = async () => {
    if (context.isInvalid) return;
    if (location.href !== url) {
      url = location.href;
      const event = new Event("jobs:locationchange");
      Object.assign(event, { newUrl: new URL(url) });
      window.dispatchEvent(event);
    }
    if (started) {
      void syncJobDetails(context).catch(() => {});
      return;
    }
    if (starting) return;
    starting = true;
    try {
      started = await startPage(
        context,
        globalThis.__jobsRecoveryStart === true,
      );
    } finally {
      starting = false;
      if (started) void syncJobDetails(context).catch(() => {});
    }
  };
  let reconnecting;
  const reconnect = () => {
    if (!context.isInvalid) return Promise.resolve();
    if (!reconnecting) {
      context = lifecycle();
      attach();
      reconnecting = startPage(context, true)
        .then((value) => {
          started = value;
        })
        .finally(() => {
          reconnecting = null;
        });
    }
    return reconnecting;
  };
  globalThis.__jobsReconnectPage = reconnect;
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (
      message?.type !== "jobs:page-reconnect" ||
      sender.id !== chrome.runtime.id ||
      sender.tab
    )
      return;
    reconnect().then(
      () => reply({ ok: !context.isInvalid }),
      (error) => reply({ error: error.message }),
    );
    return true;
  });
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      void inspect();
    });
  };
  const observer = new MutationObserver((records) => {
    if (
      !started ||
      location.href !== url ||
      records.some((record) => {
        const node =
          record.target.nodeType === 1
            ? /** @type {Element} */ (record.target)
            : record.target.parentElement;
        return (
          node?.closest(metadataSelector) ||
          [...record.addedNodes].some((added) => {
            if (added.nodeType !== 1) return false;
            const element = /** @type {Element} */ (added);
            return (
              element.matches(metadataSelector) ||
              element.querySelector(metadataSelector)
            );
          })
        );
      })
    )
      schedule();
  });
  function attach() {
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["id", "data-ph-id"],
    });
    context.addEventListener(window, "popstate", inspect);
    context.addEventListener(window, "hashchange", inspect);
    context.addEventListener(window, "online", inspect);
    context.addEventListener(window, "focus", inspect);
    if (window.navigation)
      context.addEventListener(window.navigation, "navigatesuccess", inspect);
    context.onInvalidated(() => {
      observer.disconnect();
      savedDetails = "";
    });
  }
  attach();
  void inspect();
  return context;
}
function installLinkedInTracking(context) {
  if (!/(^|\.)linkedin\.com$/.test(location.hostname)) return;
  let recorded = false;
  const selector = '[role="alert"],h2,h3';
  const observer = new MutationObserver(async (records) => {
    if (recorded) return;
    // Inspect changed confirmation nodes only. LinkedIn changes unrelated feed
    // content frequently; those changes must not rescan every heading/alert.
    const candidates = new Set();
    for (const record of records) {
      const target =
        record.target.nodeType === Node.ELEMENT_NODE
          ? /** @type {Element} */ (record.target)
          : record.target.parentElement;
      const enclosing = target?.closest(selector);
      if (enclosing) candidates.add(enclosing);
      for (const node of record.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        const element = /** @type {Element} */ (node);
        if (element.matches(selector)) candidates.add(element);
        for (const child of element.querySelectorAll(selector))
          candidates.add(child);
      }
    }
    const proof = [...candidates].find(
      (node) =>
        node.isConnected &&
        /^(?:your application was sent|application submitted)$/i.test(
          node.textContent.trim(),
        ),
    );
    if (!proof) return;
    const id =
      location.pathname.match(/\/jobs\/view\/(\d+)/)?.[1] ||
      new URL(location.href).searchParams.get("currentJobId");
    if (!id) return;
    recorded = true;
    observer.disconnect();
    await send({
      type: "saveApplication",
      jobTitle: extractJob().title,
      jobLink: "https://www.linkedin.com/jobs/view/" + id + "/",
      jobsSyncProof: "ats_confirmation",
    });
  });
  observer.observe(document.documentElement, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  context.onInvalidated(() => observer.disconnect());
}
