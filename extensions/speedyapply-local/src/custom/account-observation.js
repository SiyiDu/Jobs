// Provenance, never credential values. Only input events from the person
// invalidate a default value; synthetic events from our writer do not.
const written = new WeakMap();
export function accountFieldOwned(node) {
  return written.get(node)?.edited === false;
}
export function accountFieldWritten(node) {
  const state = { edited: false };
  written.set(node, state);
  node.addEventListener("input", (event) => {
    if (event.isTrusted) state.edited = true;
  });
}

export function observeAccount(
  nodes,
  { live, signal, target, pressed, edited },
) {
  const forms = new Set(
    nodes.map((node) => node.closest("form")).filter(Boolean),
  );
  const input = (event) => {
    if (!event.isTrusted || !live() || !nodes.includes(event.target)) return;
    const state = written.get(event.target);
    if (state) state.edited = true;
    edited();
  };
  const click = (event) => {
    if (!event.isTrusted || !live()) return;
    const control = event.target.closest?.(
      'button,input[type="submit"],[role="button"]',
    );
    const declared = target?.();
    if (
      (declared && control === declared) ||
      (control?.type === "submit" && forms.has(control.form))
    )
      pressed();
  };
  const submit = (event) => {
    if (event.isTrusted && live() && forms.has(event.target)) pressed();
  };
  document.addEventListener("input", input, true);
  document.addEventListener("click", click, true);
  document.addEventListener("submit", submit, true);
  const stop = () => {
    document.removeEventListener("input", input, true);
    document.removeEventListener("click", click, true);
    document.removeEventListener("submit", submit, true);
  };
  signal?.addEventListener("abort", stop, { once: true });
  return stop;
}
