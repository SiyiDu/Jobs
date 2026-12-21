// Hosted tenants share the portal routes. Custom domains must be known
// independently of the form markup and are limited to their portal family.
export const avatureCustomHosts = {
  "jobs.siemens.com": "externaljobs",
  "careers.mantech.com": "careers",
};

// Recruit Rooster identifies the posting by a GUID. Only its own Apply
// redirect may connect the displayed Req ID to a localized Avature detail.
export function siemensSoftwarePosting(value) {
  if (!URL.canParse(value)) return null;
  const page = new URL(value);
  if (
    page.origin !== "https://jobs.sw.siemens.com" ||
    page.username ||
    page.password
  )
    return null;
  return page.pathname.match(/^\/[^/]+\/[^/]+\/([a-f\d]{32})\/job\/?$/i)?.[1];
}

export function siemensSoftwareLink(source, target) {
  const guid = siemensSoftwarePosting(source);
  return !!guid && target === "https://rr.jobsyn.org/" + guid + "10";
}

export function siemensRequisition(doc) {
  const rows = doc.querySelectorAll("#direct_jobListingTitle .job-details > p");
  for (const row of rows) {
    const id = row.textContent.trim().match(/^Req ID:\s*(\d+)$/i)?.[1];
    if (id) return id;
  }
}

const portalIds = {
  careers: "jobId",
  externalcareers: "pipelineId",
  externaljobs: "folderId",
};

export function avaturePage(value) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password)
    return null;
  const path = url.pathname.match(
    /^(\/(?:[a-z]{2}_[a-z]{2}\/)?(careers|externalCareers|externalJobs)\/)(?:JobDetail\/(?:[^/]+\/)?(\d+)|(Application\w*|JobApplication|Register|Login))\/?$/i,
  );
  if (!path) return null;
  const family = path[2].toLowerCase();
  const step = path[4]?.toLowerCase() || "detail";
  if (step === "login" && family !== "careers") return null;
  if (
    !url.hostname.endsWith(".avature.net") &&
    avatureCustomHosts[url.hostname] !== family
  )
    return null;
  const ids = [...url.searchParams].filter(([name]) =>
    /^(?:folderId|pipelineId|jobId)$/i.test(name),
  );
  const key = portalIds[family];
  const id = path[3] || ids[0]?.[1];
  if (
    !/^\d+$/.test(id || "") ||
    ids.length !== (path[3] ? 0 : 1) ||
    (ids.length && ids[0][0] !== key)
  )
    return null;
  const portal = url.origin + path[1];
  return {
    key,
    id,
    portal,
    step,
    jobUrl: portal + "JobDetail/" + id,
  };
}

export function avatureFolderPage(value) {
  const page = avaturePage(value);
  return page?.key === "folderId" ? page : null;
}

export function avaturePipelinePage(value) {
  const page = avaturePage(value);
  return page?.key === "pipelineId" ? page : null;
}

export function avaturePipelineRegisterLink(source, target) {
  const from = avaturePipelinePage(source);
  const to = avaturePipelinePage(target);
  return (
    from?.step === "jobapplication" &&
    to?.step === "register" &&
    from.portal === to.portal &&
    from.id === to.id
  );
}

export function avatureAccountPage(value) {
  const page = avaturePage(value);
  return (
    page?.step === "register" ||
    (page?.key === "folderId" && page.step === "applicationmethods")
  );
}

// A portal link may carry the session in its query while the address bar
// shows the same step without it. Never use the public job URL alone here:
// it deliberately folds registration and login into one posting.
export function sameAvatureAccountPage(left, right) {
  if (!avatureAccountPage(left) || !avatureAccountPage(right)) return false;
  const identity = (value) => {
    const url = new URL(value);
    url.hash = "";
    url.searchParams.delete("ste_sid");
    return url.href;
  };
  return identity(left) === identity(right);
}

export function avatureFolderLink(source, target, step) {
  const from = avatureFolderPage(source);
  const to = avatureFolderPage(target);
  return !!from && !!to && to.step === step && from.jobUrl === to.jobUrl;
}

export const avatureLoginForm = "form#submitForm.form--login";

export function avatureMethodChooser(doc) {
  return (
    avatureFolderPage(doc.location.href)?.step === "applicationmethods" &&
    !doc.querySelector("form.tpt_wizard .WizardFieldInput")
  );
}
