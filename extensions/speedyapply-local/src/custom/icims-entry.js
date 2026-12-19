// A branded site can mount its jobs directory under a site slug.
export function icimsCareerPosting(page) {
  if (
    page.protocol !== "https:" ||
    page.username ||
    page.password ||
    /\.icims\.(?:com|eu)$/.test(page.hostname)
  )
    return null;
  return page.pathname.match(/^\/(?:(?<site>[\w-]+)\/)?jobs\/(?<id>\d+)\/?$/)
    ?.groups;
}

export function icimsCareerApplyLink(source, target) {
  if (!URL.canParse(source) || !URL.canParse(target)) return false;
  const requisition = icimsCareerPosting(new URL(source))?.id;
  const login = new URL(target);
  return !!(
    requisition &&
    login.protocol === "https:" &&
    !login.port &&
    !login.username &&
    !login.password &&
    /\.icims\.com$/.test(login.hostname) &&
    login.pathname.match(/^\/jobs\/(\d+)\/(?:[^/]+\/)?login\/?$/)?.[1] ===
      requisition
  );
}
