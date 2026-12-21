const hostedOrigin = "https://signin-us.ultipro.com";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function ultiproHostedOrigin(url) {
  return parseUrl(url)?.hostname === "signin-us.ultipro.com";
}

export function ultiproHostedStep(url) {
  const page = parseUrl(url);
  if (page?.origin !== hostedOrigin || page.username || page.password)
    return "";
  if (page.pathname === "/u/signup") return "create-account";
  if (page.pathname === "/u/login") return "sign-in";
  return "";
}

export function ultiproTenant(url) {
  const page = parseUrl(url);
  if (
    page?.protocol !== "https:" ||
    !/^recruiting\d*\.ultipro\.(?:com|ca)$/.test(page.host) ||
    page.username ||
    page.password
  )
    return "";
  return (
    page.pathname
      .match(/^\/([a-z0-9-]+)\/JobBoard\/([a-f0-9-]+)(?:\/|$)/i)?.[1]
      ?.toLowerCase() || ""
  );
}

export function ultiproQuickApply(source, target) {
  if (!ultiproTenant(target)) return "";
  const posting = new URL(source);
  const entry = new URL(target);
  const path = posting.pathname.replace(/\/OpportunityDetail$/, "/QuickApply");
  if (entry.pathname.replace(/\/$/, "") !== path) return "";
  const ids = entry.searchParams.getAll("opportunityId");
  // A host change must still name the exact posting. The tenant's own
  // Quick Apply URL can omit the ID, since it immediately follows this posting.
  return (ids.length === 0 && entry.origin === posting.origin) ||
    (ids.length === 1 && ids[0] === posting.searchParams.get("opportunityId"))
    ? entry.origin
    : "";
}

export async function ultiproAuthReferrer(value) {
  const page = parseUrl(value);
  if (!page) return undefined;
  return ultiproHostedStep(page.href)
    ? { origin: page.origin, digest: await ultiproAuthDigest(page.href) }
    : { origin: page.origin };
}

export function ultiproPosting(url) {
  if (!ultiproTenant(url)) return "";
  const page = new URL(url);
  const [, , , board, step] = page.pathname.split("/");
  const ids = page.searchParams.getAll("opportunityId");
  if (
    !uuid.test(board) ||
    step !== "OpportunityDetail" ||
    !uuid.test(ids[0]) ||
    ids.length !== 1 ||
    !/\/OpportunityDetail\/?$/.test(page.pathname)
  )
    return "";
  return (
    page.origin + page.pathname.replace(/\/$/, "") + "?opportunityId=" + ids[0]
  );
}

// Registration embeds the application path in private state. Reconstruct
// only the same tenant's public posting, never forward the supplied URL.
export function ultiproRegistrationPosting(page) {
  const tenant = page?.pathname.match(
    /^\/([a-z0-9-]+)\/AuthCode\/Register\/?$/i,
  )?.[1];
  if (!tenant || page.username || page.password) return "";
  const states = page.searchParams.getAll("state");
  if (states.length !== 1) return "";
  const match = states[0].match(
    /^returnUrl=\/([a-z0-9-]+)\/JobBoard\/([a-f0-9-]+)\/OpportunityApply\?opportunityId=([a-f0-9-]+)\|ta=([a-z0-9-]+)$/i,
  );
  // UKG uppercases the account tenant but preserves the original posting
  // path in returnUrl. Keep that spelling for the exact public job key.
  if (
    !match ||
    match[1].toLowerCase() !== tenant.toLowerCase() ||
    match[4].toLowerCase() !== tenant.toLowerCase()
  )
    return "";
  return ultiproPosting(
    `${page.origin}/${match[1]}/JobBoard/${match[2]}/OpportunityDetail?opportunityId=${match[3]}`,
  );
}

// Auth URLs contain opaque state. Only compare their digests within this tab.
export async function ultiproAuthDigest(url) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(new URL(url).href),
  );
  return [...new Uint8Array(bytes)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
