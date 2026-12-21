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
// reset these claims. A Workday activation permits one follow-up login without
// resetting the rest of the account flow or overriding a person's choice.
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
    // Entry only tries Email. A person completing that same step agrees
    // with the attempt, even if the first click left the chooser open.
    if (next.entry && options.provider !== "email")
      Object.assign(next, { overridden: true, force: false });
  } else if (action === "plan") {
    if (!next.overridden && !next.direction) next.direction = "sign-in";
  } else if (action === "pressed") {
    next[options.automatic + "PressedAt"] = options.at;
    next.pendingPress = null;
  } else if (action === "claim") {
    const flag =
      options.automatic === "switch" ? "switched" : options.automatic;
    const followUp = flag === "login" && options.afterVerification === true;
    ok =
      ["entry", "switched", "login", "signup", "register"].includes(flag) &&
      !next.overridden &&
      (followUp
        ? !next.loginAfterVerification &&
          !next.pendingPress &&
          (!next.login || next.loginPressedAt > 0)
        : !next[flag]);
    if (ok) {
      next[flag] = true;
      if (followUp) next.loginAfterVerification = true;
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
