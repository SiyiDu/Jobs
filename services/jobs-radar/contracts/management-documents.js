import { sameValue as same, stableStringify } from "./stable-json.js";
export { same };
const keys = new Set(["settings", "jobsKindProfiles"]);
export const allowed = (k) =>
  keys.has(k) || /^jobsResponses:[a-f0-9-]{36}$/i.test(k);
function indexed(list) {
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
export function merge(key, base, local, remote) {
  if (!allowed(key)) throw Error("Unsupported management document");
  if (same(local, base)) return remote;
  if (same(remote, base) || same(local, remote)) return local;
  if (remote === undefined) return local;
  if (local === undefined) return remote;
  if (key.startsWith("jobsResponses:")) {
    const a = indexed(base),
      b = indexed(local),
      c = indexed(remote),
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
        throw Error("同一条记录在两处修改；本地内容已保留，请核对后重试。");
    }
    return out;
  }
  // Initial bootstrap must not overwrite existing website preferences with
  // extension defaults. Later concurrent preference edits require review.
  if (base === undefined) return remote;
  throw Error("另一台设备已修改这项设置；本地内容已保留。");
}
