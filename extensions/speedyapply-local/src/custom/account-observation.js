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

export function observeDefaultAccount(
  nodes,
  { live, signal, target, pressed, edited },
) {
  const passwords = nodes.filter((node) =>
    node.matches('input[type="password"]'),
  );
  if (!passwords.length) return;
  const form = passwords[0].closest("form");
  const clean = () => live() && passwords.every(accountFieldOwned);
  const input = (event) => {
    if (event.isTrusted && passwords.includes(event.target)) {
      const state = written.get(event.target);
      if (state) state.edited = true;
      edited();
    }
  };
  const click = (event) => {
    if (!event.isTrusted || !clean()) return;
    const control = event.target.closest?.(
      'button,input[type="submit"],[role="button"]',
    );
    if (
      target
        ? control === target()
        : control?.form === form && control.type === "submit"
    )
      pressed();
  };
  const submit = (event) => {
    if (event.isTrusted && event.target === form && clean()) pressed();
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
