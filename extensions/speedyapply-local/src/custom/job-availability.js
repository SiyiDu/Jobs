import { stableStringify } from "./stable-value.js";
import { bamboohrCareersList } from "./availability-context.js";
import { JobsMatchRules } from "./job-match-rules.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsAvailabilityRules } from "./availability-rules.js";
import { ixlCareerPage } from "./greenhouse-hosted-form.js";
import { isUnavailableReceiptPage } from "./receipt-sites.js";
import {
  ns2CareerPage,
  successFactorsHostedPosting,
} from "./successfactors-entry.js";
import {
  createPostingEvidence,
  visiblePostingNode,
} from "./posting-evidence.js";
import { publicPageUrl } from "./public-job-url.js";
import { availabilityView } from "./status-catalog.js";

const ignoredContent =
  '[data-jobs-owner],script,style,textarea,[contenteditable="true"]';

// A visible wrapper inherits a hidden child's textContent. Check the nodes
// contributing text only after the whole statement has matched.
function visibleNotice(node, coveredRegion = null) {
  if (!visiblePostingNode(node, coveredRegion)) return false;
  if (!node.childElementCount) return true;
  const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  while (text.nextNode()) {
    const part = text.currentNode.parentElement;
    if (
      part !== node &&
      text.currentNode.textContent.trim() &&
      (part.closest(ignoredContent) || !visiblePostingNode(part, coveredRegion))
    )
      return false;
  }
  return true;
}

function ixlMissingPosting(url) {
  if (!ixlCareerPage(url.href)) return null;
  // IXL renders its posting error in a paragraph inside the job detail view.
  const node = document.querySelector(
    "#job-description-mount-point .job-description-main > p.job-description-error-msg",
  );
  const quote = JobsAvailabilityRules.normalize(node?.textContent);
  const code = JobsAvailabilityRules.code(quote, () => false);
  return code === "job_missing" && visibleNotice(node)
    ? { code, quote, url: url.href }
    : null;
}

function renderedMissingEntry() {
  const heading = document.querySelector(
    'h1, [role="heading"][aria-level="1"]',
  );
  if (
    !heading ||
    heading.closest('dialog,[role="dialog"],aside,nav,footer') ||
    !/^(?:404|(?:404\s*[-:|]?\s*)?(?:page |job |position )?not found)[.!]?$/i.test(
      JobsAvailabilityRules.normalize(heading.textContent),
    )
  )
    return false;
  // A consent dialog can hide the entire background from screen readers
  // while leaving it rendered. Never relax CSS or nested visibility checks.
  const covered = heading.closest('[aria-hidden="true"]');
  if (
    covered &&
    (!covered.matches('main,section,[role="main"]') ||
      ![...document.querySelectorAll('dialog,[role="dialog"]')].some(
        (dialog) =>
          /\bcookies?\b/i.test(dialog.textContent) &&
          visiblePostingNode(dialog),
      ))
  )
    return false;
  if (!visibleNotice(heading, covered)) return false;
  const root =
    covered || heading.closest('main,[role="main"]') || document.body;
  if (
    [...document.querySelectorAll('script[type="application/ld+json"]')].some(
      (node) => node.textContent.includes("JobPosting"),
    ) ||
    [
      ...document.querySelectorAll(
        'form,input:not([type="hidden"]),textarea,select,[contenteditable="true"],a,button,[role="button"],iframe',
      ),
    ].some((node) => {
      if (node.closest("[data-jobs-owner]")) return false;
      if (
        node.matches('a,button,[role="button"]') &&
        !/\bapply\b|submit application|立即申请/i.test(
          [
            node.textContent,
            node.getAttribute("aria-label"),
            node.getAttribute("href"),
          ].join(" "),
        )
      )
        return false;
      if (node.matches("iframe") && node.getBoundingClientRect().height < 200)
        return false;
      return visiblePostingNode(node, covered);
    })
  )
    return false;
  for (const node of root.querySelectorAll("p,div,span,strong,b")) {
    if (node.closest(ignoredContent) || node.textContent.length > 250) continue;
    const quote = JobsAvailabilityRules.normalize(node.textContent);
    const code = JobsAvailabilityRules.code(quote, () => false);
    if (
      (code === "page_missing" || code === "job_missing") &&
      visibleNotice(node, covered)
    )
      return { code, quote, url: location.href };
  }
  return null;
}

export let JobsAvailability;
export function initializeJobAvailability() {
  if (JobsAvailability) return;
  if (window !== window.top) return;
  let show,
    matchesPage = () => false,
    isEmptyPosting = () => false,
    last,
    seen,
    receiptTimer,
    receiptRevision = 0,
    receiptRead,
    sending = false,
    dismissed = false;
  const currentReceipt = () => !dismissed && seen?.url === location.href;
  const receiptContext = (observation) => ({
    url: observation.url,
    ...(observation.postingUrl
      ? { postingUrl: observation.postingUrl, code: observation.code }
      : {}),
  });
  function scheduleReceiptRead() {
    if (
      !currentReceipt() ||
      !["pending", "restoring", "error"].includes(last?.state)
    ) {
      clearTimeout(receiptTimer);
      receiptTimer = undefined;
    } else if (!receiptTimer) receiptTimer = setTimeout(refreshReceipt, 5000);
  }
  async function refreshReceipt({ fresh = false } = {}) {
    clearTimeout(receiptTimer);
    receiptTimer = undefined;
    if (!currentReceipt()) return;
    if (receiptRead) {
      if (!fresh) return receiptRead;
      await receiptRead;
      return refreshReceipt();
    }
    receiptRead = readReceipt();
    try {
      await receiptRead;
    } finally {
      receiptRead = undefined;
      scheduleReceiptRead();
    }
  }
  async function readReceipt() {
    const observation = seen,
      revision = receiptRevision;
    try {
      const data = await chrome.runtime.sendMessage({
        type: "jobs:availability-status",
        ...receiptContext(observation),
      });
      if (
        currentReceipt() &&
        seen === observation &&
        receiptRevision === revision &&
        data?.state &&
        data.state !== "ready"
      )
        present(data, observation.url);
    } catch {
      // A lost notification/read does not lose the durable worker receipt.
    }
  }
  function present(data, url = seen?.url) {
    if (url !== location.href) return;
    if (data.error) data = { state: "error", error: data.error };
    // A quick acknowledgement can arrive before the initial pending reply.
    if (
      last &&
      data.state === "pending" &&
      !["pending", "error"].includes(last.state)
    )
      return;
    if (last?.state === "restored" && data.state === "restoring") return;
    last = data;
    receiptRevision++;
    scheduleReceiptRead();
    if (!show || dismissed) return;
    const observation = seen;
    show({
      ...receiptContext(observation),
      state: data.state,
      ...availabilityView(data.state),
      onDismiss: () => {
        if (url === location.href) dismissed = true;
        scheduleReceiptRead();
      },
    });
  }
  const postingEvidence = createPostingEvidence(document, () => void scan());
  function detect(checkEmptyPosting = isEmptyPosting) {
    if (bamboohrCareersList(location)) return null;
    const evidence =
      postingEvidence(location.href) || ixlMissingPosting(location);
    if (evidence) return evidence;
    // Reuse the active adapter's route for company-hosted ATS pages too.
    // A generic identifier (gh_jid on any site) alone is not posting proof.
    const missingPage = isUnavailableReceiptPage(location.href);
    const supported =
      matchesPage() ||
      JobsMatchRules?.some(
        (rule) =>
          !rule.fallthrough && new RegExp(rule.host).test(location.hostname),
      );
    if (!missingPage && !(supported && JobsJobMatch.key(location.href)))
      return null;
    const page = new URL(location.href);
    const requisitions = page.searchParams.getAll("career_job_req_id");
    const postingTable =
      successFactorsHostedPosting.test(page.href) ||
      (ns2CareerPage(page) &&
        page.searchParams.get("career_ns") === "job_listing" &&
        requisitions.length === 1 &&
        /^\d+$/.test(requisitions[0]));
    const notices = "h1,h2,h3,h4,h5,h6,p,div,span,strong,b";
    const selector = postingTable ? `${notices},td` : notices;
    for (const node of [...document.querySelectorAll(selector)].slice(
      0,
      5000,
    )) {
      if (node.closest(ignoredContent)) continue;
      const quote = JobsAvailabilityRules.normalize(node.textContent);
      if (quote.length > 250) continue;
      const code = JobsAvailabilityRules.code(quote, checkEmptyPosting);
      if (
        !code ||
        code === "redirect_job_missing" ||
        (missingPage && code !== "job_missing")
      )
        continue;
      if (visibleNotice(node)) return { code, quote, url: location.href };
    }
    return null;
  }
  // On an unrecognized careers route, require both a full error screen
  // and an unstarted Jobs launch before using the shared receipt path.
  let entry;
  async function scan() {
    if (!window.document?.documentElement || sending) return;
    let found = detect();
    if (
      !found &&
      seen?.url !== location.href &&
      entry?.active() &&
      renderedMissingEntry()
    ) {
      const candidate = entry;
      if (candidate.reading) return;
      candidate.reading = true;
      const result = await chrome.runtime
        .sendMessage({
          type: "jobs:application-run",
          action: "read",
        })
        .catch(() => null);
      candidate.reading = false;
      const run = result?.data ?? result;
      if (
        !run?.fromJobs ||
        run.state !== "" ||
        candidate !== entry ||
        !window.document?.documentElement ||
        !candidate.active() ||
        sending
      )
        return;
      found = renderedMissingEntry();
      if (found) show = candidate.presenter();
    }
    if (found) await report(found);
  }
  async function report(found) {
    if (
      sending ||
      found.url !== location.href ||
      (seen && stableStringify(seen) === stableStringify(found))
    )
      return;
    sending = true;
    seen = found;
    dismissed = false;
    last = null;
    // Local terminal evidence stops entry immediately; a slow/offline sync
    // must not leave the page looking like an ordinary Apply search.
    present({ state: "pending" }, found.url);
    try {
      present(
        await chrome.runtime.sendMessage({
          type: "jobs:availability-observe",
          ...found,
        }),
        found.url,
      );
    } catch {
      present({ error: "岗位已失效；插件连接暂不可用，未确认移除" }, found.url);
    } finally {
      sending = false;
    }
  }
  JobsAvailability = Object.freeze({
    observeRedirect(presenter, observation) {
      entry = undefined;
      show = presenter;
      if (last && seen && stableStringify(seen) === stableStringify(observation))
        present(last);
      return report(observation);
    },
    watchEntry(active, presenter) {
      if (entry?.active() || seen?.url === location.href) return;
      entry = { active, presenter, reading: false };
      void scan();
    },
    attach(presenter, supported = () => false, emptyPosting = () => false) {
      entry = undefined;
      show = presenter;
      matchesPage = supported;
      isEmptyPosting = emptyPosting;
      if (last && seen?.url === location.href) present(last);
      void scan();
    },
    detect,
    refresh: refreshReceipt,
    // Keep a confirmed observation for this exact page even if the site
    // later removes its error text. Undo restores the list, not the page.
    unavailable: () => seen?.url === location.href || !!detect(() => false),
  });
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (
      msg?.type === "jobs:availability-result" &&
      typeof msg.url === "string" &&
      sender.id === chrome.runtime.id &&
      !sender.tab &&
      seen?.url === location.href &&
      (!seen.postingUrl || seen.postingUrl === msg.postingUrl) &&
      (JobsJobMatch.same(msg.url, location.href) ||
        publicPageUrl(msg.url) === publicPageUrl(location.href))
    )
      present(msg.data);
  });
  const observer = new MutationObserver(() => void scan());
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["hidden", "style", "class", "aria-hidden"],
  });
  void scan();
}
