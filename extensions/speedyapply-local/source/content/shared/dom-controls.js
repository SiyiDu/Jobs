import { navigationAction } from "../../../src/custom/autofill-settings.js";
import {
  fillAccountConsent,
  reviewAccountConsents,
} from "../../../src/custom/account-consent.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import {
  accountFieldHolds,
  accountFieldWriting,
  accountFieldManaged,
} from "../../../src/custom/account-observation.js";

// Waits and watchers belong to the page lifecycle that created them. Pausing
// or restarting an application ends that lifecycle: its pending waits never
// resolve and its watchers stop, so nothing the previous adapter scheduled
// acts on the page afterwards.
let pageLifecycle = null;
function jobsBindLifecycle(signal) {
  pageLifecycle = signal || null;
}
function owned(promise) {
  const signal = pageLifecycle;
  if (!signal) return promise;
  return new Promise((resolve, reject) =>
    promise.then(
      (value) => signal.aborted || resolve(value),
      (error) => signal.aborted || reject(error),
    ),
  );
}
function until(read, options = {}) {
  return owned(
    JobsDOMWait.until(read, {
      ...(pageLifecycle ? { signal: pageLifecycle } : {}),
      ...options,
    }),
  );
}
function watch(check, target, options) {
  const signal = pageLifecycle;
  if (signal?.aborted) return;
  const observer = new MutationObserver(() => signal?.aborted || check());
  observer.observe(target, options);
  signal?.addEventListener("abort", () => observer.disconnect(), {
    once: true,
  });
  check();
}

// A hidden success template is not an ATS receipt. Keep waiting for the
// platform's explicit success marker to become visible.
export function jobsWaitForConfirmation(platform, options = {}) {
  return until(
    () => JobsPlatformConfig.confirmation(document, platform),
    options,
  );
}

function jobsWaitForCssNodes(selector, root = document) {
  return until(
    () => {
      const nodes = Array.from(root.querySelectorAll(selector));
      return nodes.length ? nodes : null;
    },
    { root: root },
  );
}
// Credential values come only from local account settings. Declared consent
// checkboxes use the ordinary answer service, without sending account fields.
// Each field is a CSS selector, an XPath (starting with / or () or a
// function, with a text value, a check, or a spec chosen from its options.
// A field that already holds something else, from the person or a password
// manager, stays theirs; one already holding the default credential counts
// as entered. The result tells an account step whether every credential is
// the default account's, which it needs before pressing the step's button.
async function jobsFillAccount(
  fields,
  {
    canProceed = /** @type {() => boolean} */ (() => true),
    onFields = (_nodes) => {},
    overwrite = false,
    emailOnly = false,
    allowConsent = !emailOnly,
  } = {},
) {
  const signal = pageLifecycle;
  const live = JobsPageActions.guard(() => !signal?.aborted && canProceed());
  let entered = 0,
    kept = 0;
  const credentialNodes = [];
  const consents = [];
  const located = fields.map((field) => {
    const { find } = field;
    const node =
      typeof find === `function`
        ? find()
        : /^\(*\.?\//.test(find)
          ? jobsFindXPath(find)
          : document.querySelector(find);
    return { ...field, node };
  });
  onFields(
    located
      .filter(
        (field) => field.node && "value" in field && field.credential !== false,
      )
      .map((field) => field.node),
  );
  for (const { node, value, checked, spec, topic } of located) {
    if (!live()) break;
    if (!node) continue;
    if (topic === "consent") {
      if (!allowConsent) continue;
      node.dataset.jobsTopic = topic;
      const pending = await fillAccountConsent(node, live);
      if (pending) consents.push(pending);
      continue;
    }
    if (
      emailOnly &&
      (node.type === "password" || topic || checked !== undefined || spec)
    )
      continue;
    if (checked !== undefined)
      await JobsControlFields.writeChecked(node, checked, { canProceed: live });
    else if (spec)
      await JobsControlFields.chooseSpec(node, spec, {
        source: `account`,
        canProceed: live,
      });
    else if (value) {
      if (node.readOnly || (!overwrite && (node.value || autofilled(node)))) {
        if (accountFieldHolds(node, value)) {
          entered++;
          credentialNodes.push(node);
        } else kept++;
        continue;
      }
      accountFieldWriting(node);
      const written = await JobsControlFields.writeText(node, value, {
        keyboard: true,
        click: true,
        canProceed: () => live() && accountFieldManaged(node),
      });
      if (written && accountFieldManaged(node)) {
        entered++;
        credentialNodes.push(node);
      }
    }
  }
  return {
    entered,
    kept,
    credentialNodes,
    ...(consents.length
      ? {
          review: (continued, action) =>
            reviewAccountConsents(consents, live, continued, action),
        }
      : {}),
  };
}
function autofilled(node) {
  for (const selector of [":autofill", ":-webkit-autofill"])
    try {
      return node.matches(selector);
    } catch {}
  return false;
}
// A step's navigation for its run: its Next button when the step has one,
// otherwise the final submit; each only when the person's settings allow it.
export function jobsFormNavigation(platform, root, settings) {
  const resolveNavigation = () => {
    const { step, target } =
      JobsPlatformConfig.formStep(document, platform, root) || {};
    return {
      action: navigationAction(settings, step),
      stopBefore: step,
      target,
    };
  };
  return { ...resolveNavigation(), resolveNavigation };
}

function jobsStepNavigation(settings, next, submit) {
  return document.querySelector(next)
    ? {
        action: navigationAction(settings, "next"),
        stopBefore: `next`,
        selector: next,
      }
    : {
        action: navigationAction(settings, "submit"),
        stopBefore: `submit`,
        selector: submit,
      };
}
function jobsWatchCssPresence(selector, onPresent, excludedIds, onAbsent) {
  let present = false;
  const checkPresence = () => {
    const nodes = Array.from(document.querySelectorAll(selector)).filter(
      (node) => !excludedIds || !excludedIds.includes(node.id),
    );
    if (nodes.length > 0 && !present) {
      present = true;
      onPresent(nodes);
    } else if (nodes.length === 0 && present) {
      present = false;
      onAbsent?.();
    }
  };
  watch(checkPresence, document.body, { childList: true, subtree: true });
}
/** @returns {Promise<true|null>} null once the timeout passes first */
function jobsWaitForXPathRemoval(xpath, timeout = null) {
  return until(() => !jobsFindXPath(xpath), { timeout });
}
function jobsWaitForXPathNodes(xpath) {
  return until(() => {
    const nodes = jobsFindAllXPath(xpath);
    return nodes.length ? nodes : null;
  });
}
async function jobsWaitForXPathNodesWithRetry(
  xpath,
  timeout = 5000,
  maxAttempts = 1,
  onRetry,
) {
  for (let attempt = 1; ; attempt++) {
    const nodes = await until(
      () => {
        const found = jobsFindAllXPath(xpath);
        return found.length ? found : null;
      },
      { timeout },
    );
    if (nodes) return nodes;
    if (attempt >= maxAttempts) return [];
    if (onRetry) onRetry(attempt);
  }
}
function jobsFindXPath(xpath, root) {
  const snapshot = document.evaluate(
    xpath,
    root ?? document,
    null,
    XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
    null,
  );
  return snapshot.snapshotLength > 0 ? snapshot.snapshotItem(0) : null;
}
function jobsFindAllXPath(xpath, root) {
  const nodes = [],
    snapshot = document.evaluate(
      xpath,
      root || document,
      null,
      XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
      null,
    );
  for (let index = 0; index < snapshot.snapshotLength; index++) {
    const node = snapshot.snapshotItem(index);
    if (node) nodes.push(node);
  }
  return nodes;
}
function jobsWatchXPathPresence(xpath, onPresent, onAbsent) {
  let present = false;
  const checkPresence = () => {
    const node = jobsFindXPath(xpath);
    if (node && !present) {
      present = true;
      onPresent(node);
    } else if (!node && present) {
      present = false;
      onAbsent?.();
    }
  };
  watch(checkPresence, document.documentElement, {
    childList: true,
    subtree: true,
  });
}
function jobsClick(selector, useXPath = false, root = document) {
  const run = () => jobsClickValue(selector, useXPath, root);
  return JobsDiagnostics
    ? JobsDiagnostics.perform(
        "click",
        () =>
          useXPath
            ? jobsFindXPath(
                selector,
                jobsIsDocumentNode(root) ? root : undefined,
              )
            : root.querySelector(selector),
        run,
      )
    : run();
}
function jobsClickValue(selector, useXPath = false, root = document) {
  const element = useXPath
    ? jobsFindXPath(selector, jobsIsDocumentNode(root) ? root : undefined)
    : root.querySelector(selector);
  return element && JobsPageActions.click(element) ? element : null;
}
async function jobsClickAllXPath(xpath) {
  const snapshot = document.evaluate(
    xpath,
    document,
    null,
    XPathResult.UNORDERED_NODE_SNAPSHOT_TYPE,
    null,
  );
  for (let index = 0; index < snapshot.snapshotLength; index++) {
    const node = snapshot.snapshotItem(index);
    if (node && !JobsPageActions.click(node)) return null;
  }
}
function jobsWaitAndClick(selector, useXPath = false) {
  const run = () => jobsWaitAndClickValue(selector, useXPath);
  return JobsDiagnostics
    ? JobsDiagnostics.perform(
        "wait_click",
        () =>
          useXPath ? jobsFindXPath(selector) : document.querySelector(selector),
        run,
      )
    : run();
}
async function jobsWaitAndClickValue(selector, useXPath = false) {
  const nodes = await (useXPath
    ? jobsWaitForXPathNodes(selector)
    : jobsWaitForCssNodes(selector));
  return nodes.length > 0 && JobsPageActions.click(nodes[0]) ? nodes[0] : null;
}
function jobsPdfFileFromBase64(base64, fileName) {
  const decoded = atob(base64),
    bytes = Array(decoded.length);
  for (let index = 0; index < decoded.length; index++)
    bytes[index] = decoded.charCodeAt(index);
  const blob = new Blob([new Uint8Array(bytes)], { type: `application/pdf` });
  return new File([blob], fileName, { type: `application/pdf` });
}
/** @param {Document|Element|ShadowRoot} [root] */
function jobsUploadResume(resume, selector, useXPath = false, root = document) {
  const find = () =>
    typeof selector === "function"
      ? selector()
      : useXPath
        ? jobsFindXPath(selector, root)
        : root.querySelector(selector);
  const run = () => jobsUploadResumeValue(resume, find());
  return JobsDiagnostics ? JobsDiagnostics.perform("upload", find, run) : run();
}
function jobsUploadResumeValue(resume, input) {
  if (!JobsPageActions.allowed()) return null;
  if (input) {
    const run = () => {
      const transfer = new DataTransfer();
      transfer.items.add(
        jobsPdfFileFromBase64(resume.resumeBase64, resume.fileName),
      );
      input.files = transfer.files;
      JobsPageActions.dispatch(input, new Event(`input`, { bubbles: true }));
      JobsPageActions.dispatch(input, new Event(`change`, { bubbles: true }));
      return input;
    };
    const upload = JobsPlatformConfig.detect(input.ownerDocument).upload;
    return upload ? upload(input, run) : run();
  }
}
function jobsDelay(milliseconds) {
  return owned(new Promise((resolve) => setTimeout(resolve, milliseconds)));
}
function jobsWatchAttribute(
  selector,
  attributeName,
  onChange,
  useXPath = false,
) {
  let previousValue = null;
  const checkAttribute = () => {
    const value =
      (useXPath
        ? jobsFindXPath(selector)
        : document.querySelector(selector)
      )?.getAttribute(attributeName) ?? null;
    if (value === previousValue) return;
    previousValue = value;
    onChange(value);
  };
  watch(checkAttribute, document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [attributeName],
  });
}
function jobsIsDocumentNode(value) {
  return (
    typeof value == `object` &&
    !!value &&
    `nodeType` in value &&
    value.nodeType === Node.DOCUMENT_NODE
  );
}

export {
  jobsBindLifecycle,
  jobsWaitForCssNodes,
  jobsFillAccount,
  jobsStepNavigation,
  jobsWatchCssPresence,
  jobsWaitForXPathRemoval,
  jobsWaitForXPathNodes,
  jobsWaitForXPathNodesWithRetry,
  jobsFindXPath,
  jobsFindAllXPath,
  jobsWatchXPathPresence,
  jobsClick,
  jobsClickValue,
  jobsClickAllXPath,
  jobsWaitAndClick,
  jobsWaitAndClickValue,
  jobsPdfFileFromBase64,
  jobsUploadResume,
  jobsUploadResumeValue,
  jobsDelay,
  jobsWatchAttribute,
  jobsIsDocumentNode,
};
