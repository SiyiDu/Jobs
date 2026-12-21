// Career Site Builder's public posting number also identifies the Apply
// control. The requisition number printed in the job description can differ.
export const successFactorsPosting =
  /^https?:\/\/[^/?#]+\/job\/[^/?#]+\/(\d+)(?:-([a-z]{2,3}_[A-Z]{2}))?\/?(?:[?#].*)?$/;
export const ns2CareerHost = "career-hcm20.ns2cloud.com";

export function ns2CareerPage(page) {
  return (
    page.origin === "https://" + ns2CareerHost &&
    /^\/careers?\/?$/.test(page.pathname) &&
    page.searchParams.getAll("company").length === 1 &&
    !!page.searchParams.get("company")?.trim()
  );
}

const nativeHost = /(^|\.)(?:successfactors|sapsf)\.(?:com|eu)$/;

function single(params, key) {
  const values = params.getAll(key);
  return values.length === 1 ? values[0] : "";
}

// SAP can drop the tenant and requisition from the login URL after a POST.
// Keep only the routing fields, never the session or request parameters.
export function registrationRoute(page, href, action = "register") {
  if (!URL.canParse(href)) return "";
  const target = new URL(href);
  const params = target.searchParams;
  const company = single(params, "company");
  const job = single(params, "career_job_req_id");
  const namespace = single(params, "career_ns");
  const agrees = (key, value) =>
    !page.searchParams.has(key) || single(page.searchParams, key) === value;
  if (
    target.origin !== page.origin ||
    target.protocol !== "https:" ||
    target.username ||
    target.password ||
    target.pathname !== "/career" ||
    !company.trim() ||
    !/^\d+$/.test(job) ||
    single(params, "login_ns") !== action ||
    !["job_application", "job_save"].includes(namespace) ||
    !agrees("company", company) ||
    !agrees("career_job_req_id", job)
  )
    return "";
  const route = new URL("/career", page.origin);
  route.search = new URLSearchParams({
    company,
    career_job_req_id: job,
    career_ns: namespace,
    login_ns: "register",
  }).toString();
  return route.href;
}

export const successFactorsRegistration = {
  find: 'a[href*="login_ns=register"]',
  match(link) {
    const page = new URL(location.href);
    const route = registrationRoute(page, link.href);
    if (!route) return false;
    if (page.searchParams.has("company")) return true;
    // On a shared host, corroborate a missing tenant with the login form's
    // password recovery link before using that company's account memory.
    if (!nativeHost.test(page.hostname) || page.pathname !== "/career")
      return false;
    const recovery = link.ownerDocument.querySelectorAll(
      'a[href*="login_ns=forgot_pwd"]',
    );
    return (
      recovery.length > 0 &&
      Array.from(recovery).every(
        (node) => registrationRoute(page, node.href, "forgot_pwd") === route,
      )
    );
  },
};

function hostedRequisition(page) {
  if (
    page?.protocol !== "https:" ||
    page.username ||
    page.password ||
    page.port ||
    !nativeHost.test(page.hostname) ||
    page.pathname !== "/career"
  )
    return "";
  const { searchParams } = page;
  const company = searchParams.getAll("company");
  const namespace = searchParams.getAll("career_ns");
  const requisition = searchParams.getAll("career_job_req_id");
  return company.length === 1 &&
    company[0].trim() &&
    namespace.length === 1 &&
    namespace[0] === "job_listing" &&
    requisition.length === 1 &&
    /^\d+$/.test(requisition[0])
    ? requisition[0]
    : "";
}

export const successFactorsHostedPosting = {
  test: (url) => URL.canParse(url) && !!hostedRequisition(new URL(url)),
};

export const successFactorsHostedApply = {
  press: true,
  find: "#careerform button:is(#applyButton_top,#applyButton_bottom)[onclick]",
  match(button) {
    const requisition = hostedRequisition(new URL(location.href));
    const handler = button.getAttribute("onclick") || "";
    return (
      !!requisition &&
      /^\s*checkDpcs2AndProceed\(\s*\{/.test(handler) &&
      handler.match(/\bjobReqId\s*:\s*(\d+)\s*[,}]/)?.[1] === requisition &&
      /\bevtSrc\s*:\s*(['"])Apply\1/.test(handler)
    );
  },
};

export function successFactorsPostingHint(url) {
  const posting = successFactorsPosting.exec(url);
  if (!posting || !URL.canParse(url)) return false;
  const page = new URL(url);
  const markers = page.searchParams.getAll("ats");
  return (
    page.protocol === "https:" &&
    !page.username &&
    !page.password &&
    !nativeHost.test(page.hostname) &&
    (markers.length
      ? markers.length === 1 && markers[0].toLowerCase() === "successfactors"
      : !!posting[2] || /^(?:jobs|careers)\./.test(page.hostname))
  );
}

// Local Apply claims survive translated slugs and changes to locale, tracking
// parameters and fragments. Keep tenants on a shared SAP host separate.
export function successFactorsPostingKey(url) {
  if (!URL.canParse(url)) return "";
  const page = new URL(url);
  const requisition = hostedRequisition(page);
  if (requisition)
    return JSON.stringify([
      page.host,
      "successfactors_requisition",
      page.searchParams.get("company"),
      requisition,
    ]);
  const id = successFactorsPosting.exec(url)?.[1];
  if (!id) return "";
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
