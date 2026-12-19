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
  // The flags reserve one click. Only a post-click acknowledgement starts
  // the response wait. Older loginAt/registerAt values were reservation times.
  login: false,
  loginPressedAt: 0,
  signup: false,
  register: false,
  registerPressedAt: 0,
  pendingPress: null,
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
      loginPressedAt: 0,
      pendingPress: null,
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
  } else if (action === "pressed") {
    next[options.automatic + "PressedAt"] = options.at;
    next.pendingPress = null;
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
      if (flag === "login") next.force = false;
    }
  }
  if (
    JSON.stringify(next) !== JSON.stringify({ ...emptyAccountRun(), ...saved })
  )
    next.revision++;
  return { next, ok };
}
