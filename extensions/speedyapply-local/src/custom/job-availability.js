import { stableStringify } from "./stable-value.js";
import { JobsMatchRules } from "./job-match-rules.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsAvailabilityRules } from "./availability-rules.js";
import { isUnavailableReceiptPage } from "./receipt-sites.js";
import { createPostingEvidence } from "./posting-evidence.js";
import { publicPageUrl } from "./public-job-url.js";
import { availabilityView } from "./status-catalog.js";
export var JobsAvailability;
let initialized = false;
export function initializeJobAvailability() {
  if (initialized) return;
  initialized = true;
  (() => {
    if (window !== window.top) return;
    let show,
      matchesPage = () => false,
      last,
      seen,
      stable,
      timer,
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
        ...availabilityView(data, observation.quote),
        onDismiss: () => {
          if (url === location.href) dismissed = true;
          scheduleReceiptRead();
        },
        onRestore: async () => {
          if (url !== location.href || seen !== observation) return;
          present({ ...data, state: "restoring" }, url);
          try {
            const restored = await chrome.runtime.sendMessage({
              type: "jobs:availability-restore",
              ...receiptContext(observation),
              eventId: data.event_id,
            });
            if (seen === observation) present(restored, url);
          } catch {
            if (seen === observation)
              present(
                { error: "恢复尚未确认，请稍后到网站「已删除」查看" },
                url,
              );
          }
        },
      });
    }
    const postingEvidence = createPostingEvidence(document, () => void scan());
    function detect() {
      const redirected = postingEvidence(location.href);
      if (redirected) return redirected;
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
      for (const node of [
        ...document.querySelectorAll("h1,h2,h3,h4,h5,h6,p,div,span,strong,b"),
      ].slice(0, 5000)) {
        if (
          node.closest(
            '[data-jobs-owner],script,style,textarea,[contenteditable="true"]',
          )
        )
          continue;
        const quote = JobsAvailabilityRules.normalize(node.textContent);
        if (quote.length > 250) continue;
        const code = JobsAvailabilityRules.code(quote);
        if (!code || (missingPage && code !== "job_missing")) continue;
        if (!node.getClientRects().length) continue;
        let visible = true;
        for (let current = node; current; current = current.parentElement) {
          const style = getComputedStyle(current);
          if (
            current.hasAttribute("hidden") ||
            current.getAttribute("aria-hidden") === "true" ||
            style.display === "none" ||
            style.visibility === "hidden" ||
            style.opacity === "0"
          ) {
            visible = false;
            break;
          }
        }
        if (visible) return { code, quote, url: location.href };
      }
      return null;
    }
    async function scan() {
      clearTimeout(timer);
      const found = detect();
      if (!found) {
        stable = null;
        return;
      }
      const key = stableStringify(found);
      if (seen && stableStringify(seen) === key) return;
      if (stable?.key !== key) {
        stable = { key, at: Date.now() };
        timer = setTimeout(scan, 1500);
        return;
      }
      if (Date.now() - stable.at < 1500) {
        timer = setTimeout(scan, 1500 - (Date.now() - stable.at));
        return;
      }
      if (sending) return;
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
        present(
          { error: "岗位已失效；插件连接暂不可用，未确认移除" },
          found.url,
        );
      } finally {
        sending = false;
      }
    }
    JobsAvailability = Object.freeze({
      attach(presenter, supported = () => false) {
        show = presenter;
        matchesPage = supported;
        if (last && seen?.url === location.href) present(last);
        void scan();
      },
      detect,
      refresh: refreshReceipt,
      // Keep a confirmed observation for this exact page even if the site
      // later removes its error text. Undo restores the list, not the page.
      unavailable: () => seen?.url === location.href || !!detect(),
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
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(scan, 250);
    });
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["hidden", "style", "class", "aria-hidden"],
    });
    void scan();
  })();
}
