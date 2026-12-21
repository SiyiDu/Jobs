export const eightfoldAuthModal = "#candidate-auth-v2-modal";
export const eightfoldAuthEmail = `${eightfoldAuthModal} #auth-entry-email-input[type="email"]`;

const qualcommCareers = "https://careers.qualcomm.com";
export const qualcommApplyMatch = `${qualcommCareers}/careers/apply*`;

function candidateApplyUrl(value) {
  if (!URL.canParse(value)) return null;
  const page = new URL(value);
  if (
    page.protocol !== "https:" ||
    page.port ||
    page.username ||
    page.password ||
    !/^\/careers\/apply\/?$/.test(page.pathname)
  )
    return null;
  const ids = page.searchParams.getAll("pid");
  return ids.length === 1 && /^\d+$/.test(ids[0]) ? page : null;
}

export const qualcommApplyPage = (value) =>
  candidateApplyUrl(value)?.origin === qualcommCareers;

export function eightfoldCandidateEmailPage(value) {
  const page = candidateApplyUrl(value);
  return !!(
    page &&
    (page.origin === qualcommCareers ||
      /^[a-z0-9-]+\.eightfold\.ai$/.test(page.hostname))
  );
}

export function eightfoldVisibleAuth(doc) {
  const modal = doc.querySelector(eightfoldAuthModal);
  return modal?.getClientRects().length &&
    !modal.closest('[hidden],[inert],[aria-hidden="true"]') &&
    doc.defaultView.getComputedStyle(modal).visibility === "visible"
    ? modal
    : null;
}
