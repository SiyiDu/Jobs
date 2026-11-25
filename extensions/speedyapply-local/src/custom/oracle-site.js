export function oracleHost(hostname) {
  return (
    hostname === "careers.oracle.com" || /\.oraclecloud\.com$/.test(hostname)
  );
}

// Candidate Experience omits the product prefix on Oracle's public careers host.
export function oracleJobRoute(value) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !oracleHost(url.hostname)
  )
    return null;
  const pattern =
    url.hostname === "careers.oracle.com"
      ? /^(\/[\w-]+\/sites\/[\w-]+\/job\/\d+)(?:\/(apply)(?:\/(.*))?)?\/?$/i
      : /^(\/hcmUI\/CandidateExperience\/[^/]+\/sites\/[^/]+\/job\/[^/]+)(?:\/(apply)(?:\/(.*))?)?\/?$/i;
  const match = url.pathname.match(pattern);
  return (
    match && {
      postingUrl: url.origin + match[1],
      applying: !!match[2],
      step: (match[3] || "").replace(/\/$/, ""),
    }
  );
}

// The service already knows the public detail URL. Keep that identity across
// the branded application's SPA steps, including for previously bound tabs.
export function brandedOraclePosting(url) {
  return (
    (url.hostname === "careers.oracle.com" &&
      oracleJobRoute(url.href)?.postingUrl) ||
    ""
  );
}
