import { signInPlatform } from "./sign-in-scope.js";
import { JobsPlatformConfig } from "./platform-config.js";
import { JobsControlFields } from "./control-fields.js";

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
