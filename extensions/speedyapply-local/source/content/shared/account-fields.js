import { jobsFillAccount } from "./dom-controls.js";
import { runAccountStep } from "./account-step.js";

// One account supplies both the identity checked by the step and the values
// written to the page. Never pass the caller's entire options to the worker.
export function jobsAccountStep(
  { accountSettings, autofillSettings, setMessage, ctx },
  { fill, ...step },
) {
  const account = accountSettings || {};
  return runAccountStep({
    settings: autofillSettings,
    report: setMessage,
    ctx,
    ...step,
    email: account.accountEmail,
    password: account.accountPassword,
    version: account.accountVersion || 0,
    fill: fill.bind(null, account),
  });
}

// A registration can have to wait for its bound Profile. If the step was
// replaced during that wait, do not inspect the replacement's credentials.
export function accountForm(declare) {
  return async (
    account,
    canProceed = () => true,
    onFields = undefined,
    writeOptions = {},
  ) => {
    const fields = await declare(accountFields(account));
    if (!canProceed()) return;
    return jobsFillAccount(fields, { canProceed, onFields, ...writeOptions });
  };
}

export function loginForm(email, password, extra = []) {
  return accountForm((fields) => [
    fields.email(email),
    fields.password(password),
    ...extra,
  ]);
}

// Account declarations go only to jobsFillAccount. Registration details are
// ordinary Profile values and must never count as an observed credential.
export function accountFields(account) {
  return {
    email: (find) => ({ find, value: account.accountEmail }),
    password: (find) => ({ find, value: account.accountPassword }),
  };
}
export function registrationFields(profile) {
  const detail = (find, value) => ({ find, value, credential: false });
  return {
    firstName: (find) => detail(find, profile.nameData.firstName),
    lastName: (find) => detail(find, profile.nameData.lastName),
    phone: (find) => detail(find, profile.contactData.phoneNumber),
  };
}
