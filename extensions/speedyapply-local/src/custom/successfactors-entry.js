// Career Site Builder's public posting number also identifies the Apply
// control. The requisition number printed in the job description can differ.
export const successFactorsPosting =
  /^https?:\/\/[^/?#]+\/job\/[^/?#]+\/(\d+)\/?(?:[?#].*)?$/;
const nativeHost = /(^|\.)(?:successfactors|sapsf)\.(?:com|eu)$/;

export function successFactorsPostingHint(url) {
  if (!successFactorsPosting.test(url) || !URL.canParse(url)) return false;
  const page = new URL(url);
  const markers = page.searchParams.getAll("ats");
  return (
    page.protocol === "https:" &&
    !page.username &&
    !page.password &&
    !nativeHost.test(page.hostname) &&
    (markers.length
      ? markers.length === 1 && markers[0].toLowerCase() === "successfactors"
      : /^(?:jobs|careers)\./.test(page.hostname))
  );
}

// Local Apply claims survive translated slugs and changes to locale, tracking
// parameters and fragments. Keep tenants on a shared SAP host separate.
export function successFactorsPostingKey(url) {
  const id = successFactorsPosting.exec(url)?.[1];
  if (!id) return "";
  const page = new URL(url);
  if (!nativeHost.test(page.hostname) && !successFactorsPostingHint(url))
    return "";
  return JSON.stringify([
    page.host,
    "successfactors_posting",
    page.searchParams.get("company") || "",
    id,
  ]);
}

const group = ".jobDisplayShell .btn-social-apply";
const toggle = 'button.dropdown-toggle[data-toggle="dropdown"]';
const manual =
  '.dropdown-menu a.applyOption[id^="applyOption-"][id$="-manual"]';
export const successFactorsEmail = `${group} form.frmSocialSubscribe input[type="email"]`;

function forPosting(node) {
  const id = successFactorsPosting.exec(location.href)?.[1];
  const href = node?.getAttribute("href");
  if (!id || !href || !URL.canParse(href, document.baseURI)) return false;
  const target = new URL(href, document.baseURI);
  return (
    target.origin === location.origin &&
    target.pathname.match(/^\/talentcommunity\/apply\/(\d+)\/?$/)?.[1] === id
  );
}

// The manual option is a JavaScript action. Its menu button carries the
// posting URL. Neither the translated caption nor provider order identifies it.
function ordinaryOption(node) {
  const href = node?.getAttribute("href");
  return !!node && (!href || href === "#" || forPosting(node));
}

export const successFactorsApply = {
  // The page binds Apply in its script and initializes the job ID separately.
  // The raw talentcommunity URL can redirect back to the careers home page.
  press: true,
  find: `.jobDisplayShell a.dialogApplyBtn[href], ${group} ${manual}`,
  match: (node) =>
    node.matches(manual)
      ? ordinaryOption(node) &&
        forPosting(node.closest(group)?.querySelector(toggle))
      : forPosting(node),
};

export const successFactorsMenu = {
  find: `${group} ${toggle}`,
  match: (button) =>
    forPosting(button) &&
    ordinaryOption(button.closest(group)?.querySelector(manual)),
};
