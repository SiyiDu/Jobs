// Only option formats belong here. The recognized field already asks for the
// earliest starting date. Count calendar months, clamping to month end.
export function startInterval(labels, iso, reference) {
  const start = Date.parse(iso + "T00:00:00Z");
  const origin = Date.parse(String(reference).slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(start) || !Number.isFinite(origin)) return null;
  const day = Math.max(start, origin);
  const offset = (amount, unit) => {
    const n = Number(amount);
    if (unit !== "month")
      return origin + n * (unit === "week" ? 7 : 1) * 86400000;
    const date = new Date(origin);
    const y = date.getUTCFullYear(),
      m = date.getUTCMonth() + n;
    return Math.min(Date.UTC(y, m, date.getUTCDate()), Date.UTC(y, m + 1, 0));
  };
  const matches = labels.filter((label) => {
    const text = label.trim().toLowerCase().replace(/\s+/g, " ");
    if (text === "immediately") return start <= origin;
    const range = text.match(
      /^(?:in )?(\d+)\s*(?:-|–|—|to)\s*(\d+) (day|week|month)s?$/,
    );
    if (range) {
      // Preserve the original "in N–M weeks" buckets for partial weeks.
      if (range[3] === "week" && text.startsWith("in ")) {
        const weeks = Math.ceil((day - origin) / (7 * 86400000));
        return weeks >= Number(range[1]) && weeks <= Number(range[2]);
      }
      return (
        day >= offset(range[1], range[3]) && day <= offset(range[2], range[3])
      );
    }
    const limit = text.match(
      /^(?:(greater than|more than|over|less than|under|within|up to) )?(\d+)(\+)? (day|week|month)s?$/,
    );
    if (!limit || (limit[1] && limit[3])) return false;
    const end = offset(limit[2], limit[4]);
    if (limit[3]) return day >= end;
    if (limit[1] === "under" || limit[1] === "less than") return day < end;
    if (limit[1] === "within" || limit[1] === "up to") return day <= end;
    return limit[1] ? day > end : day === end;
  });
  return matches.length === 1 ? matches[0] : null;
}
