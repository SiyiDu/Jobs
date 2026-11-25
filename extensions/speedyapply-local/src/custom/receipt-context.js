import {
  receiptPosting,
  receiptScope,
  sameReceiptPosting,
} from "./receipt-sites.js";
export const receiptContextKey = (tabId) => "jobsReceiptContext:" + tabId;
// A form may take hours; the submit attempt itself still expires in 30 minutes.
export async function receiptContext(tabId, url) {
  const scope = receiptScope(url);
  if (!scope) return null;
  const value =
    /** @type {{jobUrl:string,at:number,targetUrl?:string}|undefined} */ (
      (await chrome.storage.session.get(receiptContextKey(tabId)))[
        receiptContextKey(tabId)
      ]
    );
  const age = Date.now() - value?.at;
  if (
    !value ||
    !Number.isFinite(age) ||
    age < 0 ||
    age > 8 * 60 * 60 * 1000 ||
    receiptScope(value.jobUrl) !== scope
  )
    return null;
  const current = receiptPosting(url);
  if (
    current &&
    !sameReceiptPosting(value.jobUrl, current.jobUrl) &&
    !sameReceiptPosting(value.targetUrl, current.jobUrl)
  )
    return null;
  // A tab left open during an update may still carry the vanity posting URL.
  const posting = receiptPosting(value.jobUrl);
  return posting?.site === "oracle"
    ? { ...value, jobUrl: posting.jobUrl }
    : value;
}
