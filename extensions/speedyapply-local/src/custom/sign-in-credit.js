import { avatureLoginForm } from "./avature-site.js";
import { signInPlatform } from "./sign-in-scope.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { JobsControlFields } from "./control-fields.js";
import { ultiproHostedStep } from "./ultipro-account.js";

export function isSignInPage() {
  if (ultiproHostedStep(location.href) === "sign-in") return true;
  const selectors = {
    avature: avatureLoginForm,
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
