import { signInScope } from "./sign-in-scope.js";

export const accountRunPrefix = "jobsAccountRun:";
export function accountRunKey(applicationId, url) {
  if (!applicationId) return null;
  return (
    accountRunPrefix +
    JSON.stringify([applicationId, signInScope(url) || new URL(url).host])
  );
}
export const emptyAccountRun = () => ({
  overridden: false,
  direction: "",
  switched: false,
  entry: false,
  login: false,
  loginAt: 0,
  signup: false,
  register: false,
  registerAt: 0,
  registration: null,
  force: false,
  revision: 0,
  resetAt: 0,
});
export function canRegisterAccount(mode, flow) {
  return (
    mode === "unknown" ||
    (mode === "default" && flow.signup && flow.direction === "create-account")
  );
}
// Application facts only. Page replacement and authentication outcomes do not
// reset these claims; only an explicit switch-to-default action grants a login retry.
export function changeAccountRun(saved, action, options = {}) {
  const next = { ...emptyAccountRun(), ...saved };
  let ok = true;
  if (
    ["edit", "switch", "provider"].includes(action) &&
    options.at < next.resetAt
  )
    return { next, ok };
  if (action === "reset") {
    Object.assign(next, {
      overridden: false,
      direction: "sign-in",
      login: false,
      loginAt: 0,
      force: true,
      resetAt: options.at,
    });
  } else if (action === "edit") {
    if (options.owned) Object.assign(next, { overridden: true, force: false });
  } else if (action === "switch") {
    if (next.direction && options.kind !== next.direction)
      Object.assign(next, { overridden: true, force: false });
  } else if (action === "provider") {
    if (next.entry) Object.assign(next, { overridden: true, force: false });
  } else if (action === "plan") {
    if (!next.overridden && !next.direction) next.direction = "sign-in";
  } else if (action === "claim") {
    const flag =
      options.automatic === "switch" ? "switched" : options.automatic;
    ok =
      ["entry", "switched", "login", "signup", "register"].includes(flag) &&
      !next.overridden &&
      !next[flag];
    if (ok) {
      next[flag] = true;
      if (flag === "signup") next.direction = "create-account";
      if (["switched", "login"].includes(flag)) next.direction = "sign-in";
      if (flag === "login") {
        next.force = false;
        next.loginAt = options.at;
      }
      if (flag === "register") next.registerAt = options.at;
    }
  }
  if (
    JSON.stringify(next) !== JSON.stringify({ ...emptyAccountRun(), ...saved })
  )
    next.revision++;
  return { next, ok };
}
