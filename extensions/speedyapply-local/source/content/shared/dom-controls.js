import {
  jobsPdfFileFromBase64,
  uploadPdf,
} from "../../../src/custom/pdf-upload.js";
import {
  navigationStep,
  pendingNavigation,
} from "../../../src/custom/autofill-settings.js";
import {
  fillAccountConsent,
  reviewAccountConsents,
} from "../../../src/custom/account-consent.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { awaitUpload } from "../../../src/custom/upload-completion.js";
import { controlVisibility } from "../../../src/custom/control-visibility.js";
import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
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
// When the site names a wizard stage, a button from a later stage must not
// authorize navigation until that stage runs its own pipeline.
export function jobsFormNavigation(
  platform,
  root,
  settings,
  expected = undefined,
) {
  const resolveNavigation = () => {
    const { step, target } =
      JobsPlatformConfig.formStep(document, platform, root) || {};
    if (!step) return pendingNavigation(settings, expected);
    if (expected && step !== expected)
      return { action: "fill", stopBefore: expected, target: undefined };
    return { ...navigationStep(settings, step), target };
  };
  return { ...resolveNavigation(), resolveNavigation };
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
  if (!JobsPageActions.allowed() || !input) return null;
  const selected = input.files?.[0];
  if (
    selected &&
    (input.files.length !== 1 || selected.name !== resume.fileName)
  )
    return { hold: "Review the resume attachment", manualReview: true };
  return uploadPdf(
    input,
    selected || jobsPdfFileFromBase64(resume.resumeBase64, resume.fileName),
  );
}
// Keep user-selected files. A different filename is a reason to review the
// application, never permission to overwrite the attachment.
/** @param {(visible: (node: Element) => boolean) => string | null} [readAttachment] */
async function jobsEnsureResume(resume, input, canProceed, readAttachment) {
  if (!input || !resume?.resumeBase64) return;
  const review = { hold: "Review the resume attachment", manualReview: true };
  const selected = input.files?.length;
  const name = resume.fileName;
  if (selected && (selected !== 1 || input.files[0].name !== name))
    return review;
  const scope = input.closest("form") || input.ownerDocument;
  const { visible } = controlVisibility(input.ownerDocument);
  // Remember the boundaries of the resume picker, including when the site
  // replaces it with the saved file. Never use a neighboring letter's name.
  const containers = [];
  for (let part = input.parentElement; part; part = part.parentElement) {
    if (part.querySelectorAll('input[type="file"]').length > 1) break;
    containers.push(part);
    if (part === scope || part.matches('[role="region"],fieldset')) break;
  }
  const receipt = () => {
    const owner = containers.findLast((part) => part.isConnected);
    if (!owner || owner.querySelectorAll('input[type="file"]').length > 1)
      return null;
    if (
      [
        ...owner.querySelectorAll(
          "progress,[role=progressbar],[aria-busy=true]",
        ),
      ].some(visible)
    )
      return null;
    if (readAttachment) return readAttachment(visible);
    const saved = [
      ...owner.querySelectorAll("button,a,span,li,div,p,[data-filename]"),
    ].find(
      (item) =>
        (item.getAttribute("data-filename") === name ||
          [...item.childNodes].some(
            (child) =>
              child.nodeType === 3 && child.textContent.trim() === name,
          )) &&
        visible(item),
    );
    return saved ? name : null;
  };
  const existing = receipt();
  if (existing) return existing === name ? undefined : review;
  const result = await awaitUpload(
    input,
    () => (selected ? input : jobsUploadResume(resume, () => input)),
    {
      success: () => receipt() === name,
      failure:
        "input[type=file][data-ui=resume][aria-invalid=true],.attachment-upload-button--waiting input[aria-invalid=true]",
    },
    { canProceed, timeout: 15000 },
  );
  if (result?.hold) return { ...result, manualReview: true };
  if (!result) return { hold: "Resume upload failed", manualReview: true };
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
  jobsWatchCssPresence,
  jobsWaitForXPathRemoval,
  jobsWaitForXPathNodes,
  jobsWaitForXPathNodesWithRetry,
  jobsFindXPath,
  jobsFindAllXPath,
  jobsWatchXPathPresence,
  jobsClick,
  jobsClickValue,
  jobsWaitAndClick,
  jobsWaitAndClickValue,
  jobsPdfFileFromBase64,
  jobsEnsureResume,
  jobsUploadResume,
  jobsUploadResumeValue,
  jobsDelay,
  jobsWatchAttribute,
  jobsIsDocumentNode,
};
