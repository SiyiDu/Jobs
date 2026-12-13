import {
  receiptSite,
  receiptPosting,
  jazzhrPosting,
  icimsReceiptJobUrl,
  leverReceiptJobUrl,
  ashbyApplicationJobUrl,
  ashbyReceiptPosting,
  workdayApplicationLanding,
  workdayReceiptMatchesAttempt,
  oracleCandidateRoute,
  receiptMatchesAttempt,
  RECEIPT_WINDOW_MS,
} from "./receipt-sites.js";
import { JobsJobMatch } from "./job-match.js";
import { oracleJobRoute } from "./oracle-site.js";
import {
  greenhouseCareerPostingHint,
  greenhouseHostedRoot,
} from "./greenhouse-hosted-form.js";

const excluded =
  "script,style,template,noscript,nav,footer,aside,blockquote,tr,li,article,[role='row'],[data-job-id],[data-jobs-ui],[data-jobs-owner],[itemprop='description'],.job-description,.jobDescription,[data-testid='job-description']";
function visible(node) {
  if (
    !node?.isConnected ||
    node.closest("[hidden],[inert],[aria-hidden='true']")
  )
    return false;
  for (let p = node; p; p = p.parentElement) {
    const style = node.ownerDocument.defaultView.getComputedStyle(p);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse" ||
      style.opacity === "0"
    )
      return false;
    if (p.tagName === "DETAILS" && !p.hasAttribute("open")) return false;
  }
  return true;
}
// Generic text scans exclude unrelated page regions. Explicit platform
// success containers need visibility, but may legitimately live in an article.
export function receiptVisible(node) {
  return visible(node) && !node.closest(excluded);
}
function text(node, allowed = receiptVisible) {
  if (!allowed(node) || node.closest("textarea,input,select,option")) return "";
  return [...node.childNodes]
    .map((child) =>
      child.nodeType === 3
        ? child.textContent
        : child.nodeType === 1
          ? text(child, allowed)
          : "",
    )
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

// A hosted Greenhouse form can be replaced by a receipt without a redirect.
// The posting title in the receipt must still belong to the visible job.
export function greenhouseHostedReceipt(doc) {
  if (!greenhouseCareerPostingHint(doc.URL)) return null;
  const heading = doc.querySelector("div.gh-apply-form.is-success > h2");
  if (!heading || doc.querySelector(greenhouseHostedRoot)) return null;
  const quote = text(heading);
  if (!/^Application submitted[.!]?$/i.test(quote)) return null;
  const title = text(doc.querySelector("h1"), visible);
  const message = text(heading.nextElementSibling);
  return title && message.startsWith(`Thanks for applying to ${title}.`)
    ? { url: doc.URL, quote }
    : null;
}

function workdayLandingNotice(doc) {
  const heading = "h1,h2,h3,h4,[role='heading']";
  const congratulations = /^Congratulations[.!]?$/i;
  const allowed = (node) =>
    receiptVisible(node) &&
    !node.closest('[data-automation-id="jobPostingDescription"],form');
  for (const node of doc.querySelectorAll(
    `${heading},p,[role='status'],[data-automation-id]`,
  )) {
    const label = node.textContent.trim();
    if (!acceptance.test(label) && !congratulations.test(label)) continue;
    const message = text(node, allowed);
    const quote = message.match(acceptance)?.[0];
    if (quote) return { url: doc.URL, quote };
    if (
      node.matches(heading) &&
      congratulations.test(doc.title.trim()) &&
      congratulations.test(message)
    )
      return { url: doc.URL, quote: message };
  }
  return null;
}

// Candidate Home can contain several applications. The status and submission
// date must belong to the posting linked in the same visible row.
export function workdayReceipt(doc, jobUrl, attemptedAt) {
  if (!/(^|\.)myworkday(?:jobs|site)\.com$/.test(doc.location.hostname))
    return null;
  if (doc.location.search && workdayApplicationLanding(new URL(doc.URL)))
    return workdayLandingNotice(doc);
  if (!/\/userHome\/?$/i.test(doc.location.pathname)) return null;
  const key = jobUrl && JobsJobMatch.key(jobUrl);
  let matchingRows = 0;
  let receipt = null;
  const now = Date.now();
  const dates = new Set();
  for (const time of [now, attemptedAt ?? now - RECEIPT_WINDOW_MS]) {
    const date = new Date(time);
    dates.add(date.toLocaleDateString("en-US", { dateStyle: "long" }));
    dates.add(date.toLocaleDateString("en-US"));
  }
  for (const row of doc.querySelectorAll(
    '[data-automation-id="taskListRow"]',
  )) {
    if (row.closest("[data-jobs-ui],[data-jobs-owner]")) continue;
    const urls = new Set(
      [...row.querySelectorAll("a[href]")]
        .filter(
          (link) =>
            visible(link) && workdayReceiptMatchesAttempt(doc.URL, link.href),
        )
        .map((link) => JobsJobMatch.key(link.href))
        .filter((key) => key && JSON.parse(key)[1] === "workday"),
    );
    if (urls.size !== 1 || (jobUrl && !urls.has(key))) continue;
    if (key && ++matchingRows > 1) return null;
    const cells = [
      ...row.querySelectorAll('td,[role="cell"],[role="gridcell"]'),
    ]
      .filter((cell) => !cell.querySelector("a[href]"))
      .map((cell) => text(cell, visible));
    const statuses = cells.filter((value) =>
      ["Application Received", "Under Consideration"].includes(value),
    );
    if (statuses.length !== 1) continue;
    const quote = statuses[0];
    const submitted = cells[cells.indexOf(quote) + 1];
    // Some sites only show the explicit receipt badge, without a date column.
    if (
      (quote === "Under Consideration" || submitted !== undefined) &&
      !dates.has(submitted)
    )
      continue;
    receipt = { url: doc.URL, quote, candidateRow: true };
    if (!key) break;
  }
  return receipt;
}

const oracleAcceptedStatus =
  /^Status\s*:\s*Under Consideration[\s\uE000-\uF8FF]*$/i;

export function oracleReceivedRow(doc, jobUrl, attemptedAt) {
  const page = oracleCandidateRoute(doc.URL);
  if (!page?.profile || (jobUrl && !receiptMatchesAttempt(doc.URL, jobUrl)))
    return null;
  const job = jobUrl && oracleCandidateRoute(jobUrl);
  const dateOf = (time) => new Date(time).toLocaleDateString("en-US");
  const now = Date.now();
  const dates = new Set([
    dateOf(now),
    dateOf(attemptedAt ?? now - RECEIPT_WINDOW_MS),
  ]);
  const allowed = (node) =>
    visible(node) && !node.closest("[data-jobs-ui],[data-jobs-owner]");
  const listSelector = 'ul,ol,[role="list"]';
  const postingLinks = (root) =>
    [...root.querySelectorAll("a[href]")].filter((link) => {
      const posting = oracleCandidateRoute(link.href);
      return allowed(link) && posting?.id && posting.origin === page.origin;
    });
  let receipt = null;
  for (const link of postingLinks(doc)) {
    if (job && oracleCandidateRoute(link.href).id !== job.id) continue;
    const list = link.closest(listSelector);
    if (!list) continue;
    let row = link.closest('li,[role="listitem"]');
    if (!row || !list.contains(row) || row === list) {
      row = link;
      while (row.parentElement !== list) row = row.parentElement;
    }
    // Profile links can use a different site slug. The attempt is scoped
    // to this portal, and the row must contain its official requisition link.
    if (postingLinks(row).length !== 1) continue;
    const status = [
      ...row.querySelectorAll('button,[role="button"],[aria-haspopup]'),
    ].some((node) => oracleAcceptedStatus.test(text(node, allowed)));
    const applied = [
      ...text(row, allowed).matchAll(
        /Applied on\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\b/gi,
      ),
    ];
    if (
      !status ||
      applied.length !== 1 ||
      !dates.has(applied[0].slice(1).map(Number).join("/"))
    )
      continue;
    if (receipt && job) return null;
    receipt = {
      url: doc.URL,
      quote: "Under Consideration",
      candidateRow: true,
    };
    if (!job) break;
  }
  return receipt;
}

// These are complete acceptance statements, not arbitrary occurrences of
// "success", "submitted", "thank you", a URL parameter or a disabled button.
const acceptance =
  /^(?:(?:Congratulations|Thank you for (?:applying|your application))[!.]\s*)?(?:(?:Your (?:job )?application|Application) (?:has been |was |is )?(?:successfully )?(?:submitted|received|sent)(?: successfully)?|We(?: have|'ve|’ve) received your (?:job )?application|You(?: have|'ve|’ve) (?:successfully )?submitted your (?:job )?application)(?:[!.](?=\s|$)|$)/i;

// Only the current posting's result can acknowledge an Ashby application.
const ashbyFormMetadata = new WeakMap();

export function rememberAshbyForm(doc) {
  const posting = ashbyReceiptPosting(doc.URL);
  const jobTitle = doc.querySelector("h1")?.textContent.trim() || "";
  if (posting)
    ashbyFormMetadata.set(doc, {
      posting,
      jobTitle,
      companyName:
        doc.querySelector("a img")?.getAttribute("alt")?.trim() ||
        (doc.title.includes(" @ ") ? doc.title.split(" @ ").pop().trim() : ""),
    });
  return jobTitle;
}

export function ashbySubmissionReceipt(doc) {
  if (doc.location?.hostname !== "jobs.ashbyhq.com") return null;
  const posting = ashbyReceiptPosting(doc.URL);
  if (!posting) return null;
  const captured = ashbyFormMetadata.get(doc);
  const metadata = captured?.posting === posting ? captured : null;
  const container = ".ashby-application-form-success-container";
  const excluded =
    ".ashby-job-posting-description,.ashby-application-form-field-entry,.ashby-application-form-failure-container,.ashby-application-form-blocked-application-container";
  for (const node of doc.querySelectorAll(
    `h2,${container},${container} :is(h1,h3,p,div,[role='status'])`,
  )) {
    const success = node.closest(container);
    if (!ashbyApplicationJobUrl(doc.URL) && !metadata && !success) continue;
    const quote = text(
      node,
      (element) =>
        receiptVisible(element) &&
        !element.closest(excluded) &&
        (node !== success || element.tagName !== "H2"),
    );
    const statement = quote.replace(/^Success[!.]\s*/i, "");
    // Employers can wrap the acceptance sentence in their own message.
    const accepted = success
      ? statement.split(/(?<=[.!?])\s+/).find((part) => acceptance.test(part))
      : statement.match(acceptance)?.[0];
    if (!accepted || (!success && accepted !== statement)) continue;
    return {
      node,
      url: doc.URL,
      quote: accepted === statement ? quote : accepted,
      fromApplicationForm: !!metadata,
      jobTitle: metadata?.jobTitle || "",
      companyName: metadata?.companyName || "",
    };
  }
  return null;
}

export function icimsReceiptFrame(doc, jobUrl = icimsReceiptJobUrl(doc.URL)) {
  if (!jobUrl) return null;
  const frame = doc.querySelector("iframe#icims_content_iframe");
  if (!frame || !receiptVisible(frame)) return null;
  const child = frame.contentDocument;
  return child?.documentElement && icimsReceiptJobUrl(child.URL) === jobUrl
    ? child
    : null;
}

function icimsReceiptQuote(doc, selector, pattern) {
  for (const node of doc.querySelectorAll(".iCIMS_JobContent " + selector)) {
    const message = text(node).replace(/^[\uE000-\uF8FF\s]+/, "");
    const quote = message.match(pattern)?.[0];
    if (quote) return quote.trim();
  }
  return "";
}

export function detectDuplicateApplication(doc) {
  if (leverReceiptJobUrl(doc.URL, "already-received")) {
    for (const node of doc.querySelectorAll(
      ".posting-page .message.message-warning > strong",
    )) {
      const quote = text(node);
      if (/^Your application was already submitted[.!]?$/i.test(quote))
        return { quote, node };
    }
    return null;
  }
  if (!ashbyApplicationJobUrl(doc.URL)) return null;
  for (const node of doc.querySelectorAll(
    ".ashby-application-form-blocked-application-container [role='alert'] > div,.ashby-application-form-failure-container [role='alert'] > p",
  )) {
    const match = text(node).match(
      /(?:^|[!.]\s*)(we(?: have|['’]ve) already received your (?:job )?application for this (?:role|job|position)|you(?: have|['’]ve)? already applied (?:for|to) this (?:role|job|position))(?=[,.!]|$)/i,
    );
    if (match) return { quote: match[1], node };
  }
  return null;
}

export function detectReceiptEvidence(doc) {
  const site = receiptSite(doc?.location?.href);
  if (!site) return null;
  if (site === "oracle" && oracleJobRoute(doc.URL)?.applying) {
    for (const node of doc.querySelectorAll(
      '#main :is(h1,h2,h3,h4,[role="heading"])',
    )) {
      if (!/\balready\s+applied\b/i.test(node.textContent)) continue;
      const quote = text(node);
      if (/^You already applied for this job[.!]?$/i.test(quote))
        return { url: doc.URL, quote };
    }
  }
  if (site === "janestreet") {
    const heading = doc.querySelector("#thanks-modal h4");
    return text(heading) === "Thank you for your application."
      ? { url: doc.location.href, quote: text(heading) }
      : null;
  }
  if (site === "eightfold") {
    for (const node of doc.querySelectorAll(
      "#form-submission-success-message,[data-test-id='success-form']",
    )) {
      const quote = text(node);
      if (
        quote &&
        quote.length <= 500 &&
        !/\b(?:not|error|failed|unable|draft)\b/i.test(quote)
      )
        return { url: doc.location.href, quote };
    }
  }
  for (const node of doc.querySelectorAll(
    "h1,h2,h3,h4,p,[role='status'],[role='alert'],[role='dialog']",
  )) {
    const quote = text(node);
    if (
      !quote ||
      quote.length > 700 ||
      /[?]|\b(?:not|never|failed|unable|draft|withdrawn|removed|remaining open position|will be submitted|if you|once you)\b/i.test(
        quote,
      )
    )
      continue;
    const match = quote.match(acceptance);
    if (!match) continue;
    if (
      !receiptPosting(doc.location.href) &&
      !node.closest("[role='dialog'],[role='status'],[role='alert']") &&
      !/(?:thank|success|confirm|submitted|applicationcomplete)/i.test(
        doc.location.pathname,
      )
    )
      continue;
    // In a candidate list, a receipt in another row cannot confirm this job.
    if (node.closest("tr,li,[role='row'],article,[data-job-id]")) continue;
    return { url: doc.location.href, quote: match[0].trim() };
  }
  return null;
}

export function detectRoutedReceiptEvidence(doc, jobUrl) {
  if (icimsReceiptJobUrl(doc.URL)) {
    const frame = icimsReceiptFrame(doc, jobUrl);
    const read = (selector, pattern) =>
      icimsReceiptQuote(doc, selector, pattern) ||
      (frame && icimsReceiptQuote(frame, selector, pattern));
    // The success receipt and the standing status can appear together.
    const confirmation = read(".iCIMS_SuccessMessage", acceptance);
    const quote =
      confirmation ||
      read(
        ".iCIMS_SystemMessage",
        /^You are currently submitted to this job\.?$/i,
      );
    return quote
      ? {
          url: doc.location.href,
          quote,
          jobTitle: "",
          companyName: "",
          icimsConfirmation: !!confirmation,
        }
      : null;
  }
  if (new URL(jobUrl).hostname.endsWith(".breezy.hr")) {
    for (const node of doc.querySelectorAll(".application-confirmed p")) {
      const quote = text(node).match(acceptance)?.[0].trim();
      if (quote)
        return { url: doc.location.href, quote, jobTitle: "", companyName: "" };
    }
    return null;
  }
  if (jazzhrPosting(doc.location.href)?.confirmation) {
    const heading = [...doc.querySelectorAll('h1,h2,h3,[role="heading"]')].find(
      (node) =>
        receiptVisible(node) &&
        /^Your application has been received\.$/i.test(node.textContent.trim()),
    );
    return heading
      ? {
          url: doc.location.href,
          quote: heading.textContent.trim(),
          jobTitle: "",
          companyName: "",
        }
      : null;
  }
  if (new URL(jobUrl).hostname === "jobs.smartrecruiters.com") {
    const container = doc.querySelector("oc-success-page-content");
    const heading = container?.querySelector(
      '[data-test="success-page-confirmation"]',
    );
    if (
      !heading ||
      !visible(heading) ||
      !/^Application submitted!$/i.test(heading.textContent.trim())
    )
      return null;
    for (const node of container.querySelectorAll("p")) {
      const match = node.textContent
        .replace(/\s+/g, " ")
        .trim()
        .match(
          /^(Your application for (.+) at (.+) has been submitted successfully\.)(?:\s|$)/,
        );
      if (!match || !visible(node)) continue;
      return {
        url: doc.location.href,
        quote: match[1],
        jobTitle: match[2],
        companyName: match[3],
      };
    }
    return null;
  }
  if (new URL(jobUrl).hostname === "jobs.dayforcehcm.com") {
    for (const node of doc.querySelectorAll('h1,h2,h3,[role="heading"]')) {
      const match = node.textContent
        .replace(/\s+/g, " ")
        .trim()
        .match(
          /^(Congratulations, your application has been submitted\.)(?:\s|$)/i,
        );
      if (!match || !visible(node)) continue;
      const title = [...doc.querySelectorAll("h1")].find(
        (heading) => heading !== node && visible(heading),
      );
      return {
        url: doc.location.href,
        // The confirmation number is unnecessary for acceptance or attribution.
        quote: match[1],
        jobTitle: title?.textContent.replace(/\s+/g, " ").trim() || "",
        companyName: "",
      };
    }
    return null;
  }
  // Observed Amazon summary: a completion heading and a separate paragraph
  // explicitly naming the submitted Job ID. A URL or heading alone is not proof.
  if (![...doc.querySelectorAll("h1.submission-complete")].some(visible))
    return null;
  const jobId = new URL(jobUrl).pathname.split("/").at(-1);
  for (const node of doc.querySelectorAll(".col-sm-8 > p")) {
    const quote = node.textContent.replace(/\s+/g, " ").trim();
    const match = quote.match(
      /^Thank you for applying! Your application for (.+) \(Job ID: (\d+)\) has been submitted\.(?: |$)/,
    );
    if (quote.length > 1500 || !match || match[2] !== jobId || !visible(node))
      continue;
    return {
      url: doc.location.href,
      quote,
      jobTitle: match[1],
      companyName: "Amazon",
    };
  }
  return null;
}
