import { receiptJobUrl, receiptSite } from "./receipt-sites.js";
import {
  detectReceiptEvidence,
  detectRoutedReceiptEvidence,
} from "./receipt-evidence.js";

export { receiptJobUrl } from "./receipt-sites.js";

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
