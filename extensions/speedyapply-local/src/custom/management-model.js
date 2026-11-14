import { sameValue as same, stableStringify } from "./stable-value.js";
export var JobsManagementModel;
let initialized = false;
export function initializeManagementModel() {
  if (initialized) return;
  initialized = true;
  (() => {
    const keys = new Set([
      "settings",
      "jobsKindProfiles",
      "jobsProfileChoices",
    ]);
    const allowed = (k) =>
      keys.has(k) || /^jobsResponses:[a-f0-9-]{36}$/i.test(k);
    const TAGS = { intern: "internship", newgrad: "newgrad" };
    /** @typedef {{id:string,profileName:string,tag?:string|null,isDefault?:boolean}} ProfileRow */
    // An older server lists no tags; its kind bindings and unique names stand in.
    /** @param {ProfileRow[]} profiles
     * @param {Partial<Record<'intern'|'newgrad',string>>} explicit
     * @returns {ProfileRow[]} */
    function tagged(profiles, explicit = {}) {
      if (profiles.some((p) => p.tag !== undefined)) return profiles;
      const map = legacy(profiles, explicit);
      return profiles.map((p) => {
        const kind = Object.keys(map).find((k) => map[k] === p.id);
        return { ...p, tag: kind ? TAGS[kind] : null, isDefault: !!kind };
      });
    }
    /** The default Profile of each job kind.
     * @param {ProfileRow[]} profiles
     * @param {Partial<Record<'intern'|'newgrad',string>>} explicit */
    function mappings(profiles, explicit = {}) {
      /** @type {Partial<Record<'intern'|'newgrad',string>>} */
      const result = {};
      const rows = tagged(profiles, explicit);
      for (const kind of /** @type {Array<'intern'|'newgrad'>} */ ([
        "intern",
        "newgrad",
      ])) {
        const hit = rows.find((p) => p.tag === TAGS[kind] && p.isDefault);
        if (hit) result[kind] = hit.id;
      }
      return result;
    }
    // The Profile a job uses without asking, in order: (2) the one on the
    // website link the person opened, which belongs to the board (pool) it
    // was opened from, whatever kind the server resolves the job to (a title
    // rule included); (3) the job's own choice for that pool, else for its
    // resolved kind; (4) the default of the job's kind; (5) for a job of
    // unknown kind, the default of the only tag in use. A Profile of another
    // kind than the pool's or the job's is never used; null means the person
    // chooses. Choices are kept per job and pool ("jobId:tag"); an entry under
    // the job id alone (written before pools had their own) is the choice of
    // its Profile's tag.
    /** @param {ProfileRow[]} profiles
     * @param {{kind?:'intern'|'newgrad'|null, linked?:string, linkedKind?:'intern'|'newgrad'|null, jobId?:string, choices?:Record<string,string>, explicit?:Partial<Record<'intern'|'newgrad',string>>}} job */
    function profileFor(profiles, job = {}) {
      const rows = tagged(profiles, job.explicit);
      const tag = job.kind ? TAGS[job.kind] : null;
      const pool = (job.linkedKind && TAGS[job.linkedKind]) || tag;
      const fits = (id, need) => {
        const row = id && rows.find((p) => p.id === id);
        return row && (!need || row.tag === need) ? row.id : null;
      };
      const linked = job.linked && fits(job.linked, pool);
      if (linked) return linked;
      const chosen = job.jobId
        ? choiceFor(rows, job.choices, job.jobId, pool)
        : null;
      if (chosen) return chosen;
      const tags = tag
        ? [tag]
        : [...new Set(rows.map((p) => p.tag).filter(Boolean))];
      if (tags.length !== 1) return null;
      return rows.find((p) => p.tag === tags[0] && p.isDefault)?.id || null;
    }
    // A job's own choice for one pool's tag. Without a pool (a job listed in
    // both, opened outside the website) only a single choice applies.
    /** @param {ProfileRow[]} rows @param {Record<string,string>|undefined} choices
     * @param {string} jobId @param {string|null} tag */
    function choiceFor(rows, choices, jobId, tag) {
      const tagOf = (id) => rows.find((p) => p.id === id)?.tag || null;
      const slot = (need) => {
        const own = choices?.[jobId + ":" + need];
        if (own && tagOf(own) === need) return own;
        const old = choices?.[jobId];
        return old && tagOf(old) === need ? old : null;
      };
      if (tag) return slot(tag);
      const found = [...new Set(Object.values(TAGS).map(slot).filter(Boolean))];
      return found.length === 1 ? found[0] : null;
    }
    /** @param {ProfileRow[]} profiles
     * @param {Partial<Record<'intern'|'newgrad',string>>} explicit */
    function legacy(profiles, explicit = {}) {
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
    function indexed(list, key) {
      const seen = new Map();
      return new Map(
        (list || []).map((row) => {
          const identity = row?.key ?? "invalid:" + stableStringify(row);
          const n = seen.get(identity) || 0;
          seen.set(identity, n + 1);
          return [identity + "#" + n, row];
        }),
      );
    }
    function merge(key, base, local, remote) {
      if (!allowed(key)) throw Error("Unsupported management document");
      if (same(local, base)) return remote;
      if (same(remote, base) || same(local, remote)) return local;
      if (remote === undefined) return local;
      if (local === undefined) return remote;
      if (key.startsWith("jobsResponses:")) {
        const a = indexed(base, key),
          b = indexed(local, key),
          c = indexed(remote, key),
          out = [];
        for (const id of new Set([...c.keys(), ...b.keys()])) {
          const before = a.get(id),
            left = b.get(id),
            right = c.get(id);
          if (same(left, before)) {
            if (right !== undefined) out.push(right);
          } else if (same(right, before) || same(left, right)) {
            if (left !== undefined) out.push(left);
          } else
            throw Error("同一条记录在两处修改，已保留本地修改，请核对后重试");
        }
        return out;
      }
      // Initial bootstrap must not overwrite existing website preferences with
      // extension defaults. Later concurrent preference edits require review.
      if (base === undefined) return remote;
      throw Error("同一项设置在两处修改，已保留本地修改，请核对后重试");
    }
    JobsManagementModel = {
      allowed,
      same,
      mappings,
      tagged,
      profileFor,
      choiceFor,
      merge,
    };
  })();
}
