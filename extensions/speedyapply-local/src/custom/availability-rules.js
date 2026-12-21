import {
  greenhouseMissingQuote,
  redirectMissingQuote,
} from "./availability-context.js";
// Whole terminal statements, allowing a courtesy prefix and a reference to
// the posting being viewed. Never match a closed/filled keyword in prose.
const apology = "(?:(?:we(?:'re| are) )?sorry[.!…,: -]*\\s*)?";
const subject =
  "(?:this|the) (?:job(?: posting| requisition)?|position)(?: (?:that |which )?you(?: requested|(?: are|'re) (?:trying to apply for|applying for|looking for|interested in)))?";
// A missing-posting screen can use tentative wording. The live page must
// also lack an actionable entry. The worker validates the quote alone.
const emptyPosting =
  /^(?:您正在寻找的工作可能已经关闭|the job you are looking for may have been closed)[。.!！]?$/i;
const messages = {
  page_missing:
    /^the page you are looking for (?:doesn't|does not) exist[.!]?$/i,
  job_missing: new RegExp(
    "^" +
      apology +
      subject +
      " (?:is no longer available|has been (?:closed|filled)|has expired|does not exist|was not found)[.!]?$|^(?:job(?: posting| requisition)?|position) not found[.!]?$|^Error: The (?:requested job could not be found|job that you were looking for either does not exist or is no longer open)\\.$",
    "i",
  ),
  applications_closed: new RegExp(
    "^不再接受申请[。.!！]?$|^" +
      "This job cannot be viewed at this time\\. It has either been deleted or is no longer available for application\\.(?: For more job opportunities, please click here\\.)?$|^" +
      "此职位当前无法查阅。它已被删除或不再可申请[。.](?:\\s*要了解更多工作机会，请点击\\s*此处\\s*[。.]?)?$|^" +
      apology +
      "(?:(?:" +
      subject +
      " is )?no longer accepting applications|hiring for " +
      subject +
      " has been put on hold(?: at this time)?)[.!]?$",
    "i",
  ),
};
const normalize = (value) =>
  String(value || "")
    .replaceAll("’", "'")
    .replace(/\s+/g, " ")
    .trim();
const code = (quote, isEmptyPosting = () => true) => {
  const text = normalize(quote);
  if (text === greenhouseMissingQuote) return "greenhouse_job_missing";
  if (text === redirectMissingQuote) return "redirect_job_missing";
  if (emptyPosting.test(text))
    return isEmptyPosting() ? "job_missing" : undefined;
  return Object.keys(messages).find((key) => messages[key].test(text));
};
export const JobsAvailabilityRules = Object.freeze({ code, normalize });
