import { JobsControlFields } from "./control-fields.js";
import { JobsPlatformConfig } from "./platform-config.js";

export function diagnosticScope(doc, ats, visible) {
  const matches = JobsPlatformConfig.roots(doc, ats);
  if (matches.length === 1) return { nodes: matches, kind: "adapter_form" };
  const forms = [...doc.querySelectorAll("form")].filter(visible);
  return forms.length
    ? { nodes: forms, kind: "visible_forms" }
    : {
        nodes: [doc.body || doc.documentElement],
        kind: "document_fallback",
      };
}

export const diagnosticReader = (doc, root) =>
  root
    ? JobsControlFields.create(doc, () => root)
    : JobsControlFields.create(doc);
export const diagnosticRootAdded = (node, ats) =>
  JobsPlatformConfig.containsRoot(node, ats);
export const diagnosticCompletion = (item) =>
  JobsControlFields.completion(item);
