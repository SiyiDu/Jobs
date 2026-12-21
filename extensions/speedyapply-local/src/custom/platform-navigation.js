import {
  ashbySubmissionReceipt,
  bamboohrSubmissionReceipt,
  detectDuplicateApplication,
  icimsSubmissionComponent,
  receiptMarkerVisible,
  receiptText,
} from "./receipt-evidence.js";
import { icimsReceiptJobUrl } from "./receipt-sites.js";

// A temporarily disabled action still identifies its stage. Only the final
// readiness and click checks require it to be enabled (including custom hosts).
export function navigationEnabled(node) {
  const enabled = (control) =>
    !control.disabled &&
    !control.matches(':disabled,[disabled],[aria-disabled="true"]');
  const host = node.getRootNode().host;
  return enabled(node) && (!host || enabled(host));
}

export function platformNavigation({ structure, text, detect }) {
  const fallbackRoots = 'form,[role="form"]';
  const rootKeys = {
    indeed: ["root", "main"],
    greenhouse: ["hostedRoot", "root", "olderForm", "olderRoot"],
    eightfold: ["rootXPath", "formXPath"],
    paylocity: ["root", "container"],
    rippling: ["modernRoot", "root"],
    smartrecruiters: ["root", "questionsRoot"],
  };
  function visible(node) {
    if (
      !node?.isConnected ||
      node.closest('[hidden],[inert],[aria-hidden="true"]')
    )
      return false;
    const view = node.ownerDocument.defaultView;
    for (
      let current = node;
      current?.nodeType === 1;
      current = current.parentElement
    ) {
      const style = view.getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden")
        return false;
    }
    return true;
  }
  function find(doc, selector) {
    if (!selector) return [];
    if (!selector.startsWith("/") && !selector.startsWith("("))
      return [...doc.querySelectorAll(selector)];
    const result = doc.evaluate(
      selector,
      doc,
      null,
      doc.defaultView.XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
      null,
    );
    return Array.from({ length: result.snapshotLength }, (_, i) =>
      result.snapshotItem(i),
    );
  }
  function confirmation(doc, platform) {
    if (platform === "ashby") return ashbySubmissionReceipt(doc)?.node || null;
    if (platform === "bamboohr")
      return bamboohrSubmissionReceipt(doc)?.node || null;
    if (platform === "icims" && icimsReceiptJobUrl(doc.URL))
      return icimsSubmissionComponent(doc) || null;
    const config = structure[platform];
    return (
      find(doc, config?.confirmation)
        .filter(receiptMarkerVisible)
        .find(
          (node) =>
            !config.confirmationText ||
            config.confirmationText.test(
              receiptText(node, receiptMarkerVisible),
            ),
        ) || null
    );
  }
  function appliedStatus(doc, platform = detect(doc).id) {
    if (platform === "ashby" || platform === "lever")
      return detectDuplicateApplication(doc);
    const config = structure[platform]?.appliedStatus;
    if (!config || !config.url.test(doc.location.pathname)) return null;
    // Mutation observers call this for every page change. Every receipt and
    // badge contains the marker, so text without it cannot match; the text
    // tests also run before the computed-style walk over an element.
    if (!config.marker.test(doc.documentElement?.textContent || ""))
      return null;
    for (const node of doc.querySelectorAll(config.candidates)) {
      const raw = node.textContent;
      if (!config.marker.test(raw) || node.closest(config.exclude)) continue;
      const quote = text(raw);
      if (quote.length > 150) continue;
      const badge =
        config.badge.test(quote) &&
        node.matches(config.badgeControl) &&
        !!doc.querySelector(config.postingHeading);
      if ((!config.text.test(quote) && !badge) || !visible(node)) continue;
      // A recommendation/card for another job cannot confirm the current URL.
      const card = node.closest('article,[data-automation-id="jobCard"]');
      if (card) continue;
      let transparent = false;
      for (let current = node; current; current = current.parentElement)
        if (doc.defaultView.getComputedStyle(current).opacity === "0")
          transparent = true;
      if (transparent) continue;
      return { quote, node };
    }
    return null;
  }
  // A visible, short receipt heading declared by the platform. It proves only
  // that this document shows a receipt; the worker decides whose it is.
  function submittedNotice(doc, platform = detect(doc).id) {
    const config = structure[platform]?.submittedNotice;
    if (
      !config ||
      (config.url && !config.url.test(doc.location.pathname)) ||
      !config.marker.test(doc.documentElement?.textContent || "")
    )
      return null;
    for (const node of doc.querySelectorAll(config.candidates)) {
      if (node.closest(config.exclude)) continue;
      const quote = text(node.textContent);
      if (quote.length > 80 || !config.text.test(quote) || !visible(node))
        continue;
      return { quote, node };
    }
    return null;
  }
  function rootSelectors(platform) {
    const config = structure[platform];
    return (rootKeys[platform] || ["root", "rootXPath"])
      .map((key) => config?.[key])
      .filter(Boolean);
  }
  function roots(doc, platform) {
    for (const selector of rootSelectors(platform)) {
      const matches = find(doc, selector).filter(visible);
      if (matches.length) return matches;
    }
    // A known form disappearing does not authorize a newsletter/login form.
    return structure[platform]
      ? []
      : [...doc.querySelectorAll(fallbackRoots)].filter(visible);
  }
  // Mutation consumers can notice a newly inserted form without rescanning the
  // whole document for unrelated animation outside the existing form.
  function containsRoot(node, platform) {
    if (!node || node.nodeType !== 1) return false;
    return [...rootSelectors(platform), fallbackRoots].some((selector) => {
      if (!selector.startsWith("/") && !selector.startsWith("("))
        return node.matches(selector) || !!node.querySelector(selector);
      return find(node.ownerDocument, selector).some(
        (root) => node === root || node.contains(root),
      );
    });
  }
  function root(doc, platform, owned = null) {
    const matches = roots(doc, platform);
    if (
      owned &&
      visible(owned) &&
      matches.some((node) => node === owned || node.contains(owned))
    )
      return owned;
    return matches.length === 1 ? matches[0] : null;
  }
  function applicationDialogSelector(scope) {
    const config = structure[detect(scope?.ownerDocument).id];
    return config?.applicationDialog && scope?.closest?.(config.root)
      ? config.applicationDialog
      : null;
  }
  function applicationDialog(scope) {
    const node = find(
      scope?.ownerDocument,
      applicationDialogSelector(scope),
    ).find(visible);
    if (!node) return null;
    const heading = node.ownerDocument.getElementById(
      node.getAttribute("aria-labelledby") || "",
    );
    return {
      node,
      title: text(node.contains(heading) ? heading.textContent : ""),
    };
  }
  function watchApplicationDialog(scope, changed) {
    if (!applicationDialogSelector(scope)) return () => {};
    let previous = applicationDialog(scope);
    const observer = new scope.ownerDocument.defaultView.MutationObserver(
      () => {
        const current = applicationDialog(scope);
        if (
          previous?.node === current?.node &&
          previous?.title === current?.title
        )
          return;
        previous = current;
        changed();
      },
    );
    observer.observe(scope.ownerDocument.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        "class",
        "style",
        "aria-hidden",
        "aria-modal",
        "hidden",
        "inert",
      ],
    });
    return () => observer.disconnect();
  }
  // Re-read at use time: conditional steps replace buttons and change disabled
  // state. A page with two equally valid buttons is ambiguous, not first-match.
  function navigationCandidates(
    doc,
    platform,
    action,
    owned = null,
    includeDisabled = false,
  ) {
    const config = structure[platform];
    if (!config || !["next", "submit"].includes(action)) return [];
    let selectors =
      action === "next"
        ? [config.next, config.nextXPath, config.questionsNext]
        : [
            config.submit,
            config.submitXPath,
            config.olderSubmit,
            config.formSubmit,
          ];
    if (platform === "workday") {
      const review = find(doc, config.reviewRoot).some(visible);
      // Final submission is owned by the adapter's explicit review pipeline.
      // Merely observing the shared footer must not create submit authority.
      selectors = !review && action === "next" ? [config.next] : [];
    }
    let nodes = selectors.flatMap((selector) => find(doc, selector));
    if (config.submitHost && action === "submit")
      nodes = find(doc, config.submitHost)
        .filter(visible)
        .flatMap((host) => [
          ...(host.shadowRoot?.querySelectorAll(config.submitInner) || []),
        ]);
    const owner = root(doc, platform, owned);
    // Never let a stale step borrow the buttons of an unrelated live form.
    if (owned && owner && owner !== owned && !owned.contains(owner)) return [];
    const steps = config.steps;
    if (
      owner &&
      steps?.[action] &&
      (!steps[action + "Page"] ||
        steps[action + "Page"].test(doc.location.pathname))
    ) {
      const caption = (node) =>
        text(
          node.getAttribute("aria-label") ||
            (node.tagName === "INPUT" ? node.value : node.textContent),
        );
      nodes.push(
        ...[...owner.querySelectorAll(steps.controls)].filter(
          (node) =>
            !node.closest(
              '[role="dialog"],dialog,[data-jobs-ui],[data-jobs-owner]',
            ) &&
            (!node.form ||
              owner.contains(node.form) ||
              node.form === owner ||
              node.form.contains(owner)) &&
            steps[action].test(caption(node)),
        ),
      );
    }
    const candidates = [...new Set(nodes)].filter(
      (node) =>
        ((owner &&
          (owner.contains(node) || owner.contains(node.getRootNode()?.host))) ||
          (config.detachedSubmit &&
            action === "submit" &&
            !node.closest("form"))) &&
        visible(node) &&
        (includeDisabled || navigationEnabled(node)),
    );
    return candidates;
  }
  function navigation(doc, platform, action, owned = null) {
    const candidates = navigationCandidates(doc, platform, action, owned);
    return candidates.length === 1 ? candidates[0] : null;
  }

  function formStep(doc, platform, owned) {
    if (owned && !visible(owned)) return null;
    const next = navigationCandidates(doc, platform, "next", owned, true);
    const submit = navigationCandidates(doc, platform, "submit", owned, true);
    if (next.length + submit.length !== 1) return null;
    return next.length
      ? { step: "next", target: next[0] }
      : { step: "submit", target: submit[0] };
  }

  return {
    find,
    root,
    roots,
    applicationDialog,
    watchApplicationDialog,
    navigation,
    formStep,
    confirmation,
    appliedStatus,
    submittedNotice,
    containsRoot,
  };
}
