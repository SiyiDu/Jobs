import { jobsFillAccount } from "./dom-controls.js";

// A sign-in form declares its two locators. The existing account step owns
// permission, credential observation, and whether it may press the button.
export function loginForm(email, password, extra = []) {
  return (
    account,
    canProceed = () => true,
    onFields = undefined,
    writeOptions = {},
  ) => {
    const fields = accountFields(account);
    return jobsFillAccount(
      [fields.email(email), fields.password(password), ...extra],
      { canProceed, onFields, ...writeOptions },
    );
  };
}

// Keep the account version paired with the credentials for jobsAccountStep.
export function accountCredentials(account) {
  return {
    email: account.accountEmail,
    password: account.accountPassword,
    version: account.accountVersion || 0,
  };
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
