import { JobsOperator } from "./operator-state.js";

// The default account is in use exactly when the fields hold its credentials.
// Sites re-render inputs and password managers refill them, so which node
// received a value, or who typed it, proves nothing about whose account it is.
export function accountFieldHolds(node, value) {
  if (!value || !node.value) return false;
  return node.type === "password"
    ? node.value === value
    : node.value.trim().toLowerCase() === value.trim().toLowerCase();
}
// Only an in-progress write follows its node: a person typing into the field
// while it is being written stops the write.
const written = new WeakMap();
export function accountFieldManaged(node) {
  return written.get(node)?.edited === false;
}
export function accountFieldWriting(node) {
  const state = { edited: false };
  written.set(node, state);
  node.addEventListener("input", (event) => {
    if (event.isTrusted) state.edited = true;
  });
}
// Only declared controls and person-origin keyboard actions teach choices.
// Native submit can be trusted after script click/requestSubmit: never listen
// to it, nor infer a submit from a button's default type or userActivation.
export function observeAccount(
  nodes,
  {
    live,
    signal,
    target,
    pressed,
    edited,
    links = () => [],
    providers = () => [],
    switched = (_kind) => {},
    chosen = (_provider) => {},
  },
) {
  let enterButton = null;
  const fields = () => (typeof nodes === "function" ? nodes() : nodes);
  const person = (event) =>
    event.isTrusted && live() && JobsOperator.canLearn();
  const input = (event) => {
    if (!person(event) || !fields().includes(event.target)) return;
    const state = written.get(event.target),
      owned = state?.edited === false;
    if (state) state.edited = true;
    edited({ owned, node: event.target });
  };
  const click = (event) => {
    if (!person(event)) return;
    const path = event.composedPath?.() || [];
    const hit = (node) =>
      node &&
      (path.includes(node) ||
        node === event.target ||
        node.contains(event.target));
    const provider = providers().find((item) => hit(item.node));
    if (provider) return chosen(provider.kind);
    const link = links().find((item) => hit(item.node));
    if (link) return switched(link.kind);
    const button = target?.();
    // Enter can produce a trusted implicit click in the same event turn.
    if (event.detail === 0 && button === enterButton) return;
    if (hit(button)) pressed();
  };
  const keydown = (event) => {
    if (
      person(event) &&
      event.key === "Enter" &&
      !event.isComposing &&
      !event.repeat &&
      fields().includes(event.target)
    ) {
      enterButton = target?.();
      setTimeout(() => {
        enterButton = null;
      }, 0);
      pressed();
    }
  };
  document.addEventListener("input", input, true);
  document.addEventListener("click", click, true);
  document.addEventListener("keydown", keydown, true);
  const stop = () => {
    document.removeEventListener("input", input, true);
    document.removeEventListener("click", click, true);
    document.removeEventListener("keydown", keydown, true);
  };
  signal?.addEventListener("abort", stop, { once: true });
  return stop;
}
