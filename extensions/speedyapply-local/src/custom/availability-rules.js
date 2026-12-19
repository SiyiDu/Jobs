import { greenhouseMissingQuote } from "./availability-context.js";
export var JobsAvailabilityRules;
let initialized = false;
export function initializeAvailabilityRules() {
  if (initialized) return;
  initialized = true;
  (() => {
    // Whole terminal statements, allowing a courtesy prefix and a reference to
    // the posting being viewed. Never match a closed/filled keyword in prose.
    const apology = "(?:(?:we(?:'re| are) )?sorry[.!…,: -]*\\s*)?";
    const subject =
      "(?:this|the) (?:job(?: posting| requisition)?|position)(?: (?:that |which )?you(?: requested|(?: are|'re) (?:trying to apply for|applying for|looking for|interested in)))?";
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
    const code = (quote) =>
      normalize(quote) === greenhouseMissingQuote
        ? "greenhouse_job_missing"
        : Object.keys(messages).find((key) =>
            messages[key].test(normalize(quote)),
          );
    JobsAvailabilityRules = Object.freeze({ code, normalize });
  })();
}
