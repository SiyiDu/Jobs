// Read only the provider's public widget and response presence. Never enter
// its cross-origin frame, invoke its API, click it or retain its response token.
const hCaptchaResponse = '[name="h-captcha-response"]';
const providers = [
  {
    container: ".g-recaptcha",
    frame: 'iframe[src*="/recaptcha/"][src*="/anchor"]',
    response: '[name="g-recaptcha-response"]',
  },
  {
    container: ".h-captcha",
    frame: 'iframe[src*="hcaptcha.com/"][title*="checkbox" i]',
    response: hCaptchaResponse,
  },
];
const challenge =
  'iframe[src*="/recaptcha/"][src*="/bframe"],iframe[title*="challenge" i]:not([title*="checkbox" i])';

export function invisibleHCaptchaInitializing(form) {
  if (!form) return false;
  // The SDK adds this field when rendering the widget. Its presence matters
  // here, since the site's submit handler starts verification after the click.
  return [...form.querySelectorAll('.h-captcha[data-size="invisible"]')].some(
    (widget) => !widget.querySelector(hCaptchaResponse),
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
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.opacity === "0"
    )
      return false;
  }
  return true;
}
function widgets(scope, provider) {
  return [
    ...new Set(
      [
        ...scope.querySelectorAll(`${provider.container},${provider.frame}`),
      ].map((node) => node.closest(provider.container) || node),
    ),
  ];
}
function visibleFrame(widget, provider) {
  if (widget.matches('[data-size="invisible"]')) return null;
  // Containers establish response ownership, not a visible human check.
  // Providers can preload hidden frames inside an otherwise visible wrapper.
  const frames = widget.matches(provider.frame)
    ? [widget]
    : [...widget.querySelectorAll(provider.frame)];
  return frames.find(
    (frame) =>
      visible(frame) && !frame.matches('iframe[src*="size=invisible"]'),
  );
}
function answered(widget, scope, provider) {
  // Explicit renderers may put the response beside the iframe. Only borrow
  // that response when its ancestor contains exactly this one provider widget.
  for (let part = widget; part; part = part.parentElement) {
    if (part !== widget && widgets(part, provider).length !== 1) return false;
    const responses = [...part.querySelectorAll(provider.response)];
    if (responses.length)
      return responses.length === 1 && !!responses[0].value?.trim();
    if (part === scope || part.matches?.("form")) break;
  }
  return false;
}
function inspectVerification(scope) {
  if (!scope) return { present: false, pendingWidget: null };
  const doc = scope.ownerDocument || scope;
  // A challenge dialog lives outside the form and can reopen after a token
  // was issued. Its visibility takes precedence over any previous response.
  const dialog = [...doc.querySelectorAll(challenge)].find(visible);
  if (dialog) return { present: true, pendingWidget: dialog };
  let present = false;
  for (const provider of providers) {
    for (const widget of widgets(scope, provider)) {
      const frame = visibleFrame(widget, provider);
      if (!frame) continue;
      present = true;
      if (!answered(widget, scope, provider))
        return { present, pendingWidget: frame };
    }
  }
  return { present, pendingWidget: null };
}
export function pendingVerificationWidget(scope) {
  return inspectVerification(scope).pendingWidget;
}
export function humanVerification(scope) {
  const { present, pendingWidget } = inspectVerification(scope);
  return { present, pending: !!pendingWidget };
}
export function watchHumanVerification(scope, changed, reportInitial = false) {
  const doc = scope.ownerDocument || scope;
  const win = doc.defaultView;
  let active = true,
    timer,
    scheduled,
    previous;
  const check = () => {
    if (!active) return;
    win.clearTimeout(timer);
    const state = humanVerification(scope);
    const key = `${state.present}:${state.pending}`;
    if (key !== previous && (previous !== undefined || reportInitial))
      changed(state);
    previous = key;
    // Providers often assign textarea.value without an event or DOM mutation.
    // Poll only while a visible widget exists, including response expiration.
    if (state.present) timer = win.setTimeout(check, 750);
  };
  const schedule = () => {
    if (scheduled != null) return;
    scheduled = win.setTimeout(() => {
      scheduled = null;
      check();
    }, 100);
  };
  const selector = [
    challenge,
    ...providers.flatMap((p) => [p.container, p.frame, p.response]),
  ].join(",");
  const relevant = (node) =>
    node.nodeType === 1 &&
    (node.matches(selector) ||
      node.closest(".g-recaptcha,.h-captcha") ||
      node.querySelector(selector));
  const observer = new win.MutationObserver((records) => {
    if (
      records.some((record) =>
        record.type === "attributes"
          ? relevant(record.target)
          : [...record.addedNodes, ...record.removedNodes].some(relevant) ||
            record.target.closest?.(".g-recaptcha,.h-captcha"),
      )
    )
      schedule();
  });
  observer.observe(doc.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      "src",
      "title",
      "class",
      "style",
      "hidden",
      "inert",
      "aria-hidden",
      "data-size",
      "name",
      "value",
    ],
  });
  const input = (event) => {
    if (relevant(event.target)) schedule();
  };
  doc.addEventListener("input", input, true);
  doc.addEventListener("change", input, true);
  check();
  return () => {
    active = false;
    observer.disconnect();
    win.clearTimeout(timer);
    win.clearTimeout(scheduled);
    doc.removeEventListener("input", input, true);
    doc.removeEventListener("change", input, true);
  };
}
