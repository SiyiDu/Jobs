import {
  same,
  allowed,
  merge,
} from "../../../../services/jobs-radar/contracts/management-documents.js";
export var JobsManagementModel;
let initialized = false;
export function initializeManagementModel() {
  if (initialized) return;
  initialized = true;
  (() => {
    /** @param {Array<{id:string,profileName:string}>} profiles
     * @param {Partial<Record<'intern'|'newgrad',string>>} explicit */
    function mappings(profiles, explicit = {}) {
      const result = { ...explicit };
      for (const [
        kind,
        pattern,
      ] of /** @type {Array<['intern'|'newgrad',RegExp]>} */ ([
        ["intern", /^(intern|internship|实习)$/i],
        ["newgrad", /^(new[ -]?grad|ng|全职)$/i],
      ])) {
        if (result[kind] && !profiles.some((p) => p.id === result[kind]))
          delete result[kind];
        const hits = profiles.filter((p) => pattern.test(p.profileName.trim()));
        if (!result[kind] && hits.length === 1) result[kind] = hits[0].id;
      }
      return result;
    }
    JobsManagementModel = { allowed, same, mappings, merge };
  })();
}
