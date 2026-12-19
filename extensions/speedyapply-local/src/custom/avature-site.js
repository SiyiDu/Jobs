// Avature's folder-based portals keep the same requisition from JobDetail
// through the account chooser and the application wizard.
export const avatureFolderHosts = ["jobs.siemens.com"];

export function avatureFolderPage(value) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (
    !avatureFolderHosts.includes(url.hostname) ||
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password
  )
    return null;
  const path = url.pathname.match(
    /^(\/(?:[a-z]{2}_[a-z]{2}\/)?externaljobs\/)(?:JobDetail\/(?:[^/]+\/)?(\d+)|(Application\w*|JobApplication|Register))\/?$/i,
  );
  if (!path) return null;
  const ids = [...url.searchParams].filter(([name]) =>
    /^(?:folderId|pipelineId|jobId)$/i.test(name),
  );
  const id = path[2] || ids[0]?.[1];
  if (
    !/^\d+$/.test(id || "") ||
    ids.length !== (path[2] ? 0 : 1) ||
    (ids.length && ids[0][0] !== "folderId")
  )
    return null;
  return {
    id,
    step: path[3]?.toLowerCase() || "detail",
    jobUrl: url.origin + path[1] + "JobDetail/" + id,
  };
}

// A pipeline chooser can offer login and a separate upload-later link.
// This is an entry route, independent of permission to use local credentials.
export function avaturePipelinePage(value) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    !url.hostname.endsWith(".avature.net") ||
    url.port ||
    url.username ||
    url.password
  )
    return null;
  const path = url.pathname.match(
    /^(\/(?:[a-z]{2}_[a-z]{2}\/)?externalCareers\/)(JobApplication|Register)\/?$/i,
  );
  const ids = [...url.searchParams].filter(([name]) =>
    /^(?:folderId|pipelineId|jobId)$/i.test(name),
  );
  if (
    !path ||
    ids.length !== 1 ||
    ids[0][0] !== "pipelineId" ||
    !/^\d+$/.test(ids[0][1])
  )
    return null;
  return {
    portal: url.origin + path[1],
    step: path[2].toLowerCase(),
    id: ids[0][1],
  };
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
  const step = avatureFolderPage(value)?.step;
  return step === "applicationmethods" || step === "register";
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
