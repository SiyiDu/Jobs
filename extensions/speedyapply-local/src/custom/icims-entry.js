// Branded iCIMS career sites can link straight to the same requisition's login.
export function icimsCareerApplyLink(source, target) {
  if (!URL.canParse(source) || !URL.canParse(target)) return false;
  const posting = new URL(source);
  const login = new URL(target);
  const requisition = posting.pathname.match(/^\/jobs\/(\d+)\/?$/)?.[1];
  return !!(
    requisition &&
    posting.protocol === "https:" &&
    !posting.username &&
    !posting.password &&
    !/\.icims\.(?:com|eu)$/.test(posting.hostname) &&
    login.protocol === "https:" &&
    !login.port &&
    !login.username &&
    !login.password &&
    /\.icims\.com$/.test(login.hostname) &&
    login.pathname.match(/^\/jobs\/(\d+)\/(?:[^/]+\/)?login\/?$/)?.[1] ===
      requisition
  );
}
