import { JobsControlFields } from "../../../src/custom/control-fields.js";

// A declaration names a platform control, never an inferred Apply/Submit.
// Pick the visible copy: career sites often keep a second mobile header hidden.
export function jobsStepControl(declaration, root = document) {
  if (!declaration) return null;
  const { find, name, shadow, match } =
    typeof declaration === "string" ? { find: declaration } : declaration;
  const nodes = /^\(*\.?\//.test(find)
    ? (() => {
        const result = document.evaluate(
          find,
          root,
          null,
          XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
          null,
        );
        return Array.from({ length: result.snapshotLength }, (_, i) =>
          result.snapshotItem(i),
        );
      })()
    : Array.from(root.querySelectorAll(find));
  const reader = JobsControlFields.create(document);
  const available = (node) =>
    reader.visible(node) &&
    !node.disabled &&
    !node.matches('[disabled],[aria-disabled="true"]');
  const targets = shadow
    ? nodes
        .filter(available)
        .flatMap((host) => [
          ...(host.shadowRoot?.querySelectorAll(shadow) || []),
        ])
    : nodes;
  return (
    targets.find(
      (node) =>
        available(node) &&
        (!match || match(node)) &&
        (!name ||
          (
            node.getAttribute("aria-label") ||
            node.value ||
            node.textContent ||
            ""
          )
            .trim()
            .replace(/\s+/g, " ")
            .toLowerCase() === name.toLowerCase()),
    ) || null
  );
}
