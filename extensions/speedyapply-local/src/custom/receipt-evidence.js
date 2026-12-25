import {
  receiptSite,
  receiptPosting,
  jazzhrPosting,
  icimsReceiptJobUrl,
  leverReceiptJobUrl,
  ashbyApplicationJobUrl,
  ashbyReceiptPosting,
  bamboohrPostingUrl,
  workableApplicationJobUrl,
  workdayApplicationLanding,
  workdayReceiptMatchesAttempt,
  oracleCandidateRoute,
  receiptMatchesAttempt,
  pinpointReceiptJobUrl,
  paylocityReceiptJobUrl,
  RECEIPT_WINDOW_MS,
} from "./receipt-sites.js";
import { platformStructure } from "./platform-structure.js";
import { JobsJobMatch } from "./job-match.js";
import { oracleJobRoute } from "./oracle-site.js";
import {
  greenhouseCareerPostingHint,
  greenhouseHostedRoot,
  isGreenhouseHostedRedirect,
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
function receiptComponent(doc, selector) {
  return [...doc.querySelectorAll(selector)].find(receiptVisible);
}

function componentReceipt(doc, selector) {
  return receiptComponent(doc, selector) ? { url: doc.URL, quote: "" } : null;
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

export { text as receiptText, visible as receiptMarkerVisible };

export function greenhouseHostedReceipt(doc) {
  if (!greenhouseCareerPostingHint(doc.URL)) return null;
  if (doc.querySelector(greenhouseHostedRoot)) return null;
  if (isGreenhouseHostedRedirect(doc.URL)) {
    const heading = doc.querySelector(
      ".heading--container h2.layout-container__title",
    );
    if (!/^Thank You For Applying[.!]?$/i.test(text(heading))) return null;
    const panel = heading.closest(".heading--container");
    for (const paragraph of panel.querySelectorAll("p")) {
      const quote = text(paragraph).match(
        /^Your application has been received\.(?=\s|$)/i,
      )?.[0];
      if (quote) return { url: doc.URL, quote };
    }
    return null;
  }
  // An inline receipt's posting title must still match the visible job.
  const heading = doc.querySelector("div.gh-apply-form.is-success > h2");
  if (!heading) return null;
  const quote = text(heading);
  if (!/^Application submitted[.!]?$/i.test(quote)) return null;
  const title = text(doc.querySelector("h1"), visible);
  const message = text(heading.nextElementSibling);
  return title && message.startsWith(`Thanks for applying to ${title}.`)
    ? { url: doc.URL, quote }
    : null;
}

// CXS renders this icon in the guest submission popup. The same icon
// container holds the employer logo in ordinary sign-in and account views.
const workdayGuestReceiptIcon =
  '[data-automation-id="popUpDialog"] [data-automation-id="signInContent"] ' +
  '[data-automation-id="auth_form_img_container"] svg.wd-icon-check-circle';

// After sign-in Workday may show search results instead of the receipt.
export function workdayCandidateHome(doc) {
  if (!doc.location.search || !workdayApplicationLanding(new URL(doc.URL)))
    return null;
  const shown = (selector) =>
    [...doc.querySelectorAll(selector)].filter(visible);
  if (
    !shown("#accountSettingsButton").length ||
    !shown('[data-automation-id="jobSearchPage"]').length ||
    shown('[role="dialog"],[aria-modal="true"],input[type="password"]').length
  )
    return null;
  const buttons = shown(
    'button[data-automation-id="navigationItem-Candidate Home"]',
  );
  const button = buttons[0];
  return buttons.length === 1 &&
    !button.disabled &&
    !button.form &&
    button.getAttribute("aria-disabled") !== "true" &&
    !button.closest("[data-jobs-ui],[data-jobs-owner]")
    ? button
    : null;
}

// Candidate Home can contain several applications. The status and submission
// date must belong to the posting linked in the same visible row.
export function workdayReceipt(doc, jobUrl, attemptedAt) {
  if (!/(^|\.)myworkday(?:jobs|site)\.com$/.test(doc.location.hostname))
    return null;
  if (doc.location.search && workdayApplicationLanding(new URL(doc.URL)))
    return [...doc.querySelectorAll(workdayGuestReceiptIcon)].some(
      receiptVisible,
    )
      ? { url: doc.URL, quote: "" }
      : null;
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
      /^(?:Application Received|Under Consideration|Application Under Review)$/i.test(
        value,
      ),
    );
    if (statuses.length !== 1) continue;
    const quote = statuses[0];
    const submitted = cells[cells.indexOf(quote) + 1];
    // Some sites only show the explicit receipt badge, without a date column.
    if (
      (!/^Application Received$/i.test(quote) || submitted !== undefined) &&
      !dates.has(submitted)
    )
      continue;
    receipt = { url: doc.URL, quote, candidateRow: true };
    if (!key) break;
  }
  return receipt;
}

// Oracle can render the colon with ::after, leaving adjacent label and value text.
const oracleAcceptedStatus =
  /^Status(?:\s*:)?\s*(Under Consideration|To Be Reviewed)[\s\uE000-\uF8FF]*$/i;

function oracleProfileToast(doc) {
  for (const region of doc.querySelectorAll('.notifications[role="alert"]')) {
    if (!receiptVisible(region)) continue;
    const quote = text(
      region,
      (node) =>
        visible(node) &&
        !node.closest(
          'button,[role="button"],form,[data-jobs-ui],[data-jobs-owner]',
        ),
    );
    if (/^Thank you for your job application[.!]$/i.test(quote))
      return { url: doc.URL, quote, oracleToast: true };
  }
  return null;
}

export function oracleProfileReceipt(doc, jobUrl, attemptedAt) {
  const page = oracleCandidateRoute(doc.URL);
  if (!page?.profile || (jobUrl && !receiptMatchesAttempt(doc.URL, jobUrl)))
    return null;
  const job = jobUrl && oracleCandidateRoute(jobUrl);
  const toast = oracleProfileToast(doc);
  // Wake the worker with the toast. Its live recheck supplies the attempted job.
  if (toast && !job) return toast;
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
      return posting?.id && allowed(link);
    });
  const rows = new Set();
  for (const link of postingLinks(doc)) {
    const list = link.closest(listSelector);
    if (!list) continue;
    let row = link.closest('li,[role="listitem"]');
    if (!row || !list.contains(row) || row === list) {
      row = link;
      while (row.parentElement !== list) row = row.parentElement;
    }
    rows.add(row);
  }
  for (const tile of doc.querySelectorAll(
    'li.cs-application-tile,[role="listitem"].cs-application-tile',
  )) {
    if (tile.closest(listSelector) && allowed(tile)) rows.add(tile);
  }
  let receipt = null;
  let needsMatchingRow = false;
  for (const row of rows) {
    const links = postingLinks(row).map((link) =>
      oracleCandidateRoute(link.href),
    );
    // Some Oracle portals render a span instead of a posting link. The tile's
    // metadata lists employer, requisition and applied date, in that order.
    const metadata = row.matches(".cs-application-tile")
      ? [...row.querySelectorAll(".cs-job-info__metadata")].filter(allowed)
      : [];
    const fields = metadata.length === 1 ? metadata[0].children : null;
    const tileId =
      fields?.length === 3 &&
      fields[1].matches("span") &&
      /^Applied on\s+/i.test(text(fields[2], allowed))
        ? text(fields[1], allowed)
        : "";
    const matchesJob =
      job && (tileId === job.id || links.some((link) => link.id === job.id));
    if (job && !matchesJob && !toast) continue;
    const applied = [
      ...text(row, allowed).matchAll(
        /Applied on\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\b/gi,
      ),
    ];
    const recent =
      applied.length === 1 &&
      dates.has(applied[0].slice(1).map(Number).join("/"));
    // A toast alone suffices until the dashboard shows a current or target row.
    if (recent || matchesJob) needsMatchingRow = true;
    if (job && !matchesJob) continue;
    if (
      !recent ||
      links.length > 1 ||
      (links.length && links[0].origin !== page.origin)
    )
      continue;
    if (links.length && tileId && links[0].id !== tileId) continue;
    const id = links[0]?.id || tileId;
    if (!/^\d+$/.test(id) || (job && id !== job.id)) continue;
    const controls = Array.from(
      row.querySelectorAll('button,[role="button"],[aria-haspopup]'),
      (node) => text(node, allowed),
    );
    if (toast) {
      if (
        receipt ||
        controls.some((label) =>
          /^(?:Status(?:\s*:)?\s*Unconfirmed|Confirm(?: application)?)[\s\uE000-\uF8FF]*$/i.test(
            label,
          ),
        )
      )
        return null;
      receipt = toast;
      continue;
    }
    let status;
    for (const label of controls) {
      status = label.match(oracleAcceptedStatus)?.[1];
      if (status) break;
    }
    if (!status) continue;
    if (receipt && job) return null;
    receipt = {
      url: doc.URL,
      quote: status,
      candidateRow: true,
    };
    if (!job) break;
  }
  return needsMatchingRow ? receipt : toast;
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
  const posting = ashbyReceiptPosting(doc.URL);
  if (!posting) return null;
  const excluded =
    ".ashby-job-posting-description,.ashby-application-form-field-entry,.ashby-application-form-failure-container,.ashby-application-form-blocked-application-container";
  // Ashby renders this component for the successful submission state. The
  // employer's message inside it can contain arbitrary wording and links.
  const node = Array.from(
    doc.querySelectorAll(".ashby-application-form-success-container"),
  ).find((element) => receiptVisible(element) && !element.closest(excluded));
  if (!node) return null;
  const captured = ashbyFormMetadata.get(doc);
  const metadata = captured?.posting === posting ? captured : null;
  return {
    node,
    url: doc.URL,
    quote:
      text(node.querySelector(":scope > h2")) || "Ashby application success",
    fromApplicationForm: !!metadata,
    jobTitle: metadata?.jobTitle || "",
    companyName: metadata?.companyName || "",
  };
}

export function bamboohrSubmissionReceipt(doc) {
  if (!bamboohrPostingUrl(doc.URL)) return null;
  const interactive = doc.querySelectorAll(
    'form#job-application-form,button[data-bi-id="careers-site-apply-button"]',
  );
  if ([...interactive].some(visible)) return null;
  const allowed = (node) => receiptVisible(node) && !node.closest("form");
  for (const node of doc.querySelectorAll("p")) {
    const quote = text(node, allowed);
    const heading = node.previousElementSibling;
    if (/^您的申请已成功提交[。.]?$/.test(quote)) {
      // The localized Fabric receipt groups its heading and body in one box.
      if (
        !node.matches('[data-fabric-component="BodyText"]') ||
        !heading?.matches('h2[data-fabric-component="Headline"]') ||
        !/^谢谢[！!。]?$/.test(text(heading, allowed))
      )
        continue;
    } else if (
      !/^Your application (?:has been|was) (?:successfully )?submitted(?: successfully)?[.!]?$/i.test(
        quote,
      )
    )
      continue;
    return {
      node,
      url: doc.URL,
      quote,
      jobTitle: text(doc.querySelector("h1") || doc.querySelector("h3")),
      companyName: "",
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

export function icimsSubmissionComponent(doc) {
  return receiptComponent(doc, ".iCIMS_JobContent .iCIMS_SuccessMessage");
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
        return { url: doc.URL, quote, previouslyApplied: true };
    }
  }
  if (site === "janestreet") {
    return componentReceipt(doc, "#thanks-modal");
  }
  if (site === "pinpoint" && pinpointReceiptJobUrl(doc.URL))
    return componentReceipt(doc, platformStructure.pinpoint.confirmation);
  if (site === "comeet")
    return componentReceipt(doc, platformStructure.comeet.confirmation);
  if (site === "eightfold") {
    const result = componentReceipt(
      doc,
      platformStructure.eightfold.confirmation,
    );
    if (result) return result;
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
  if (bamboohrPostingUrl(jobUrl)) {
    const receipt = bamboohrSubmissionReceipt(doc);
    if (!receipt) return null;
    const { node, ...evidence } = receipt;
    return evidence;
  }
  if (workableApplicationJobUrl(doc.URL)) {
    const { root, confirmation } = platformStructure.workable;
    if (receiptComponent(doc, root)) return null;
    const receipt = componentReceipt(doc, confirmation);
    return (
      receipt && {
        ...receipt,
        jobTitle: text(doc.querySelector('h1[data-ui="job-title"]')),
        companyName:
          doc
            .querySelector('[data-ui="header-logo"] img')
            ?.getAttribute("alt")
            ?.trim() || "",
      }
    );
  }
  if (icimsReceiptJobUrl(doc.URL)) {
    const frame = icimsReceiptFrame(doc, jobUrl);
    // The success receipt and the standing status can appear together.
    const confirmation =
      icimsSubmissionComponent(doc) ||
      (frame && icimsSubmissionComponent(frame));
    const submitted = (root) =>
      icimsReceiptQuote(
        root,
        ".iCIMS_SystemMessage",
        /^You are currently submitted to this job\.?$/i,
      );
    const quote = confirmation
      ? ""
      : submitted(doc) || (frame && submitted(frame));
    return confirmation || quote
      ? {
          url: doc.location.href,
          quote,
          jobTitle: "",
          companyName: "",
          previouslyApplied: !confirmation,
        }
      : null;
  }
  if (new URL(jobUrl).hostname.endsWith(".breezy.hr")) {
    return componentReceipt(doc, ".application-confirmed:not(.red) i.fa-check");
  }
  if (jazzhrPosting(doc.URL)?.confirmation)
    return componentReceipt(doc, ".page-body.success");
  if (pinpointReceiptJobUrl(doc.URL))
    return componentReceipt(doc, platformStructure.pinpoint.confirmation);
  if (paylocityReceiptJobUrl(doc.URL))
    return componentReceipt(
      doc,
      ".success-form-subheading img[src$='/ApplicationSuccess.png']",
    );
  if (new URL(jobUrl).hostname === "jobs.smartrecruiters.com") {
    const heading = receiptComponent(
      doc,
      `${platformStructure.smartrecruiters.confirmation} [data-test="success-page-confirmation"]`,
    );
    if (!heading) return null;
    const container = heading.closest(
      platformStructure.smartrecruiters.confirmation,
    );
    // Older English results can fill missing display metadata. The component
    // proves acceptance independently of the employer or language.
    for (const node of container.querySelectorAll("p")) {
      const match = text(node).match(
        /^Your application for (.+) at (.+) has been submitted successfully\.(?:\s|$)/,
      );
      if (!match) continue;
      return {
        url: doc.URL,
        quote: "",
        jobTitle: match[1],
        companyName: match[2],
      };
    }
    return { url: doc.URL, quote: "" };
  }
  if (new URL(jobUrl).hostname === "jobs.dayforcehcm.com")
    return componentReceipt(doc, platformStructure.dayforce.confirmation);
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
