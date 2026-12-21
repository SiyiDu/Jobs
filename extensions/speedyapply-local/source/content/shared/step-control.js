import { JobsControlFields } from "../../../src/custom/control-fields.js";
import { navigationEnabled } from "../../../src/custom/platform-navigation.js";

// A declaration names a platform control, never an inferred Apply/Submit.
// Pick the visible copy: career sites often keep a second mobile header hidden.
/** @param {Document | Element} root */
export function jobsStepControl(declaration, root = document, unique = false) {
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
  const available = (node) => reader.visible(node) && navigationEnabled(node);
  const targets = shadow
    ? nodes
        .filter(available)
        .flatMap((host) => [
          ...(host.shadowRoot?.querySelectorAll(shadow) || []),
        ])
    : nodes;
  const matches = (node) =>
    available(node) &&
    (!match || match(node)) &&
    (!name ||
      (node.getAttribute("aria-label") || node.value || node.textContent || "")
        .trim()
        .replace(/\s+/g, " ")
        .toLowerCase() === name.toLowerCase());
  if (
    shadow &&
    declaration.backgroundHost &&
    document.visibilityState === "hidden" &&
    document.readyState === "complete" &&
    nodes.length === 1 &&
    !nodes[0].shadowRoot?.querySelector(shadow) &&
    navigationEnabled(nodes[0]) &&
    declaration.backgroundHost(nodes[0])
  )
    return nodes[0];
  if (!unique) return targets.find(matches) || null;
  const candidates = targets.filter(matches);
  return candidates.length === 1 ? candidates[0] : null;
}
