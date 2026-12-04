// Pinpoint serves the same posting and application on its tenant hostname or
// on a verified employer career domain. The URL's ats parameter is optional.
export const pinpointBrandedHost = "careers.wolve.com";

export function pinpointHostedDomain(hostname) {
  return /\.pinpointhq\.com$/.test(hostname);
}

export function pinpointPosting(value) {
  if (!URL.canParse(value)) return null;
  const page = new URL(value);
  if (page.protocol !== "https:" || page.username || page.password) return null;
  const path = page.pathname.match(
    /^(\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?postings\/([\w-]+))(\/applications(?:\/(?:new|thanks))?)?\/?$/i,
  );
  if (!path) return null;
  return {
    id: path[2],
    jobUrl: page.origin + path[1],
    applying: !!path[3],
    thanks: /\/thanks$/i.test(path[3] || ""),
    branded: page.hostname === pinpointBrandedHost,
    hosted: pinpointHostedDomain(page.hostname),
  };
}

export function pinpointBrandedJobUrl(value) {
  const posting = pinpointPosting(value);
  return posting?.branded ? posting.jobUrl : "";
}

export function pinpointApplyLink(source, target) {
  const posting = pinpointPosting(source);
  if (!posting || posting.applying || !URL.canParse(target)) return false;
  const link = new URL(target);
  return (
    !link.username &&
    !link.password &&
    link.origin + link.pathname.replace(/\/$/, "") ===
      `${posting.jobUrl}/applications/new`
  );
}
