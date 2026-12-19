import { avatureFolderPage } from "./avature-site.js";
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

// A linked ATS form can resolve the same Jobs record and Profile as the
// branded posting. A different requisition or a jobless login cannot use it.
export async function linkedReceiptSource(tabId, url) {
  if (!receiptPosting(url)) return "";
  const context = await receiptContext(tabId, url);
  const folder = avatureFolderPage(url);
  if (folder) return context?.jobUrl || folder.jobUrl;
  return context?.targetUrl &&
    sameReceiptPosting(context.targetUrl, url) &&
    new URL(url).origin === new URL(context.targetUrl).origin
    ? context.jobUrl
    : "";
}
