import { JobsJobMatch } from "./job-match.js";
import {
  ashbyApplicationJobUrl,
  leverReceiptJobUrl,
  receiptJobUrl,
  receiptSite,
} from "./receipt-sites.js";
import {
  detectReceiptEvidence,
  detectRoutedReceiptEvidence,
} from "./receipt-evidence.js";

export { receiptJobUrl } from "./receipt-sites.js";

// A prior application notice is scoped to this posting even when the person
// opened it directly, without an application attempt in this tab.
export function priorApplicationJobUrl(value) {
  const posting =
    ashbyApplicationJobUrl(value) ||
    leverReceiptJobUrl(value, "already-received");
  if (posting) return posting;
  const key = JobsJobMatch.key(value);
  return key && JSON.parse(key)[1] === "workday" ? value : "";
}

// Receipt observation does not start an autofill adapter or read a Profile.
export function detectApplicationReceipt(doc) {
  const jobUrl = receiptJobUrl(doc?.location?.href);
  if (!jobUrl) return null;
  if (receiptSite(doc.location.href)) {
    const found = detectReceiptEvidence(doc);
    return found ? { ...found, jobTitle: "", companyName: "" } : null;
  }
  return detectRoutedReceiptEvidence(doc, jobUrl);
}
