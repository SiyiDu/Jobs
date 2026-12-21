import { ns2CareerPage } from "../src/custom/successfactors-entry.js";
import { sameAvatureAccountPage } from "../src/custom/avature-site.js";
import { eightfoldCandidateEmailPage } from "../src/custom/eightfold-site.js";
import {
  ultiproHostedOrigin,
  ultiproHostedStep,
} from "../src/custom/ultipro-account.js";

// Account secrets stay on supported HTTPS origins. Embedded sign-in pages
// must report the same actual origin as their URL and top-level page;
// an opaque sandbox or unrelated frame must never receive the account.
const domains = [
  "myworkdayjobs.com",
  "myworkdaysite.com",
  "icims.com",
  "icims.eu",
  "successfactors.com",
  "successfactors.eu",
  "sapsf.com",
  "sapsf.eu",
  "ultipro.com",
  "ultipro.ca",
  "careers.tiktok.com",
  "lifeattiktok.com",
  "dayforcehcm.com",
];

export function canReadAccountEmail(sender) {
  return (
    sender.frameId === 0 &&
    !!sender.documentId &&
    sender.url === sender.tab?.url &&
    eightfoldCandidateEmailPage(sender.url) &&
    (sender.origin === undefined ||
      sender.origin === new URL(sender.url).origin) &&
    (!sender.documentLifecycle || sender.documentLifecycle === "active")
  );
}

export function canReadAccount(sender, hostedSource = "") {
  try {
    const page = new URL(sender.url),
      tab = new URL(sender.tab?.url);
    return (
      (Number.isInteger(sender.frameId) &&
        sender.frameId >= 0 &&
        (sender.origin === page.origin ||
          (sender.frameId === 0 && sender.origin === undefined)) &&
        page.protocol === "https:" &&
        page.origin === tab.origin &&
        !page.username &&
        !page.password &&
        (!ultiproHostedOrigin(page.href) ||
          (hostedSource &&
            ultiproHostedStep(page.href) &&
            sender.frameId === 0 &&
            page.href === tab.href &&
            (!sender.documentLifecycle ||
              sender.documentLifecycle === "active"))) &&
        ((sender.frameId === 0 &&
          (!sender.documentLifecycle ||
            sender.documentLifecycle === "active") &&
          sameAvatureAccountPage(page.href, tab.href)) ||
          (sender.frameId === 0 &&
            page.href === tab.href &&
            (!sender.documentLifecycle ||
              sender.documentLifecycle === "active") &&
            ns2CareerPage(page)) ||
          domains.some(
            (domain) =>
              page.hostname === domain || page.hostname.endsWith("." + domain),
          ))) === true
    );
  } catch {
    return false;
  }
}
