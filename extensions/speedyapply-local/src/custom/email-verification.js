import { oracleHost, oracleJobRoute } from "./oracle-site.js";

const greenhouseGroup = "fieldset#email-verification";
const oracleDigit = 'input[aria-label^="Enter verification code digit " i]';
export const emailVerificationSelector = `${greenhouseGroup},${oracleDigit}`;
const challenges = new WeakMap();

export function validEmailVerificationCode(code, length, numeric = false) {
  return (
    typeof code === "string" &&
    code.length === length &&
    (numeric ? /^\d+$/ : /^[a-z0-9]+$/i).test(code)
  );
}

function isOracle(doc) {
  return (
    doc.location?.protocol === "https:" && oracleHost(doc.location.hostname)
  );
}

function isGreenhouse(doc) {
  return (
    doc.location?.protocol === "https:" &&
    /^(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io$/.test(
      doc.location?.hostname || "",
    )
  );
}

function visible(node) {
  if (
    !node?.isConnected ||
    node.closest('[hidden],[inert],[aria-hidden="true"]')
  )
    return false;
  for (let parent = node; parent; parent = parent.parentElement) {
    const style = node.ownerDocument.defaultView.getComputedStyle(parent);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

function greenhouseVerification(scope) {
  const group = scope.querySelector(`#application-form ${greenhouseGroup}`);
  if (!visible(group)) return null;
  const fields = [...group.querySelectorAll('input[id^="security-input-"]')];
  const complete =
    fields.length >= 2 &&
    fields.length <= 20 &&
    fields.every(
      (field, index) =>
        field.id === `security-input-${index}` &&
        field.getAttribute("type") === "text" &&
        field.getAttribute("maxlength") === "1",
    );
  return { group, fields, complete, numeric: false };
}

function oracleVerification(scope, doc) {
  if (oracleJobRoute(doc.location.href)?.step.toLowerCase() !== "email")
    return null;
  const fields = [...scope.querySelectorAll(oracleDigit)].filter(
    (field) => field.closest("#main") && visible(field),
  );
  if (!fields.length) return null;
  let group = fields[0].parentElement;
  while (fields.some((field) => !group.contains(field)))
    group = group.parentElement;
  const complete =
    fields.length === 6 &&
    fields.every((field, index) => {
      const label = field.getAttribute("aria-label");
      const digit =
        /^Enter verification code digit (\d+) of (?:six|6)\.?$/i.exec(label);
      return (
        Number(digit?.[1]) === index + 1 &&
        /^(?:text|tel)$/i.test(field.getAttribute("type") || "text")
      );
    });
  return { group, fields, complete, numeric: true };
}

export function readEmailVerification(scope) {
  if (!scope) return null;
  const doc = scope.ownerDocument || scope;
  const layout = isGreenhouse(doc)
    ? greenhouseVerification(scope)
    : isOracle(doc)
      ? oracleVerification(scope, doc)
      : null;
  if (!layout) return null;
  const { group, fields, complete, numeric } = layout;
  const writable =
    complete &&
    fields.every(
      (field) =>
        !field.matches(':disabled,[readonly],[aria-disabled="true"]') &&
        visible(field),
    );
  let challenge = challenges.get(group);
  const url = doc.location.href;
  if (
    !challenge ||
    challenge.url !== url ||
    fields.length !== challenge.fields.length ||
    fields.some((field, index) => field !== challenge.fields[index])
  ) {
    challenge = { id: doc.defaultView.crypto.randomUUID(), fields, url };
    challenges.set(group, challenge);
  }
  return { ...challenge, group, length: writable ? fields.length : 0, numeric };
}

export function watchEmailVerification(doc, changed) {
  if (!isGreenhouse(doc) && !isOracle(doc)) return () => {};
  let previous = readEmailVerification(doc);
  const relevant = (node) => {
    if (node.nodeType !== 1) return false;
    if (
      previous &&
      (previous.group.contains(node) || node.contains(previous.group))
    )
      return true;
    return !!(
      node.closest(emailVerificationSelector) ||
      node.querySelector(emailVerificationSelector)
    );
  };
  const observer = new doc.defaultView.MutationObserver((records) => {
    if (
      !records.some((record) =>
        record.type === "attributes"
          ? relevant(record.target)
          : (record.target.nodeType === 1 &&
              record.target.closest(emailVerificationSelector)) ||
            [...record.addedNodes, ...record.removedNodes].some(relevant),
      )
    )
      return;
    const current = readEmailVerification(doc);
    if (current?.id !== previous?.id || current?.length !== previous?.length) {
      previous = current;
      changed();
    }
  });
  observer.observe(doc.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      "id",
      "type",
      "maxlength",
      "hidden",
      "inert",
      "style",
      "class",
      "aria-label",
      "aria-hidden",
      "disabled",
      "readonly",
      "aria-disabled",
    ],
  });
  return () => observer.disconnect();
}

export async function fillEmailVerification(doc, id, code, write, allowed) {
  const challenge = readEmailVerification(doc);
  if (!allowed() || challenge?.id !== id || !challenge?.length)
    return { error: "验证码页面已变化，请检查当前岗位。" };
  if (!validEmailVerificationCode(code, challenge.length, challenge.numeric))
    return {
      error: `请输入 ${challenge.length} 位${challenge.numeric ? "数字" : "字母或数字"}。`,
    };
  const current = () => {
    const live = readEmailVerification(doc);
    return allowed() && live?.id === id && live.length === challenge.length;
  };
  try {
    for (const [index, field] of challenge.fields.entries()) {
      if (!current()) break;
      if (
        field.value !== code[index] &&
        !(await write(field, code[index], {
          canProceed: current,
          blur: false,
          change: false,
        }))
      )
        break;
    }
    if (
      current() &&
      challenge.fields.every((field, index) => field.value === code[index])
    )
      return { ok: true };
  } catch {
    // The code and errors raised by page handlers stay out of diagnostics.
  }
  return { error: "网页未保留完整验证码，请检查原网页后重试。" };
}
