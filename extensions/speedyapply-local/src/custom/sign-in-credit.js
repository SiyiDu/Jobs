import { signInPlatform } from "./sign-in-scope.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { JobsControlFields } from "./control-fields.js";

// Both records describe the same event: advance has accepted a new live step.
export function noteApplicationStep(record, note) {
  creditSignInStep(record.root, record.current);
  note(
    "auto_step_started",
    null,
    JSON.stringify({
      step:
        record.root.getAttribute("data-automation-id") || record.root.tagName,
      action: record.action,
    }),
  );
}

export function isSignInPage() {
  const selectors = {
    workday: JobsPlatformConfig.structure.workday.signInControl,
    tiktok: 'button[data-test="signInBtn"]',
    successfactors: "form:has(#username):has(#password)",
    dayforce: "#loginForm",
    ultipro: "form.auth-form",
  };
  const selector = selectors[signInPlatform(location.href)];
  return (
    !!selector &&
    [...document.querySelectorAll(selector)].some((node) =>
      JobsControlFields.create(document).visible(node),
    )
  );
}

// One shared success signal: an actual run begins on an existing declared
// application root. iCIMS (including candidate registration) is not enrolled.
export function creditSignInStep(root, current) {
  const platform = signInPlatform(location.href);
  if (!platform || !current()) return;
  const reader = JobsControlFields.create(document);
  const account =
    'input[type="password"],#username,#verifyEmailForm,[data-automation-id="resetPasswordButton"]';
  if (
    [...document.querySelectorAll(account)].some((node) => reader.visible(node))
  )
    return;
  if (
    !JobsPlatformConfig.roots(document, platform).some(
      (node) => node === root || node.contains(root),
    )
  )
    return;
  if (!current()) return;
  void chrome.runtime
    .sendMessage({
      type: "jobs:sign-in-memory",
      action: "credit",
      documentUrl: location.href,
    })
    .catch(() => {});
}
