import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import {
  addressFields,
  profileFields,
  disclosureFields,
} from "../shared/profile-fields.js";
import {
  oracleFillHistory,
  oracleHistoryOwner,
} from "../shared/oracle-history.js";
import {
  navigationAction,
  pendingNavigation,
} from "../../../src/custom/autofill-settings.js";
import { JobsPlatformConfig } from "../../../src/custom/platform-config.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import {
  JobsControlFields,
  inDocumentOrder,
} from "../../../src/custom/control-fields.js";
import { controlVisibility } from "../../../src/custom/control-visibility.js";
import { JobsAutomatic } from "../../../src/custom/automatic-fill.js";
import { reportFailure } from "../../../src/custom/automatic-field-policy.js";
import { JobsPageSession } from "../../../src/custom/control-content.js";
import { JobsSubmissionGuard } from "../../../src/custom/submission-guard.js";
import { JobsJobMatch } from "../../../src/custom/job-match.js";
import { oracleJobRoute } from "../../../src/custom/oracle-site.js";
import { sameOraclePhone } from "../../../src/custom/oracle-controls.js";
import { readEmailVerification } from "../../../src/custom/email-verification.js";
import { jobsEnsureResume } from "../shared/dom-controls.js";
// Oracle Recruiting Candidate Experience. The host route deliberately excludes
// Taleo, job descriptions, sign-in and candidate self-service pages.
// Contact and address names are also used in inline résumé editors.
function oracleField(root, selector) {
  const { visible } = controlVisibility(root.ownerDocument);
  return () =>
    [...root.querySelectorAll(selector)].find(
      (node) => visible(node) && !oracleHistoryOwner(node),
    );
}
function contactBindings(root, profile) {
  const person = profileFields({
    nameData: profile.nameData || {},
    contactData: profile.contactData || {},
  });
  const address = profile.addressData || {},
    geo = addressFields(address);
  const find = (selector) => oracleField(root, selector);
  const findPhone = find('input[type="tel"]');
  const phone = findPhone(),
    phoneNumber = profile.contactData?.phoneNumber;
  // A new run can revalidate the same number left by an earlier attempt.
  const retryPhone =
    phone?.matches('.phone-row .phone-row__input[aria-invalid="true"]') &&
    sameOraclePhone(phone.value, phoneNumber);
  return [
    person.firstName(find('input[name="firstName"]')),
    person.lastName(find('input[name="lastName"]')),
    person.middleName(find('input[name="middleNames"]'), {
      name: "middle-names",
    }),
    person.email(
      find(
        'input:is([name="email"], [type="email"][name="primary-email"]):not([readonly])',
      ),
    ),
    {
      name: "phone",
      find: findPhone,
      answer: (node) =>
        !retryPhone ||
        (node === phone &&
          node.getAttribute("aria-invalid") === "true" &&
          sameOraclePhone(node.value, phoneNumber))
          ? phoneNumber && { tiers: [[phoneNumber]], equals: sameOraclePhone }
          : null,
      replace: retryPhone,
    },
    geo.country(find('input[name="country"]')),
    geo.address1(find('input[name="addressLine1"]')),
    geo.address2(find('input[name="addressLine2"]')),
    geo.state(find('input[name="region2"]')),
    geo.city(find('input[name="city"]')),
    geo.county(() => {
      const input = find('input[name="region1"]')();
      return [...(input?.labels || [])].some((label) =>
        /^county\s*\*?$/i.test(label.textContent.trim()),
      )
        ? input
        : null;
    }),
    {
      name: "postal-code",
      find: find('input[name="postalCode"]'),
      answer: JobsProfileAnswers.postalPlaceSpec(address) || address.postalCode,
    },
  ];
}
async function oracleFillContact(root, profile) {
  return JobsFormPipeline.bind(contactBindings(root, profile));
}
function raceBinding(root, profile) {
  const disclose = disclosureFields(profile.employmentData);
  const reader = JobsControlFields.create(document, () => root);
  const races = reader
    .scan()
    .filter(
      (row) =>
        row.public.type === "checkbox" &&
        row.public.question.startsWith(
          "Select the races you identify with. — ",
        ),
    );
  // Optional individual race boxes are outside the required-question pass.
  // Preserve a manual selection; let the common EEO rule choose from the
  // labelled group so this entrance agrees with supplementation.
  if (races.some((row) => row.node.checked)) return;
  if (races.length) return disclose("race", () => races[0].node);
}
async function oracleFillDemographics(root, profile, canProceed = () => true) {
  const binding = raceBinding(root, profile);
  if (binding) await JobsFormPipeline.bind([binding], { canProceed });
}

function resumeInput(root) {
  return [...root.querySelectorAll('input[type="file"]')].find((node) =>
    [...(node.labels || [])].some(
      (label) => label.textContent.trim() === "Upload Resume",
    ),
  );
}

// One page, one ledger. Merge Profile bindings and ordinary rule decisions
// before writing. The history reconciler supplies its live editor boundaries.
async function oracleFillApplication(root, profile, canProceed = () => true) {
  const name = profile.nameData || {};
  const bindings = [
    ...contactBindings(root, profile),
    {
      name: "website",
      find: oracleField(root, 'input[name="siteLink-1"]'),
      answer: profile.websiteData?.linkedin || profile.websiteData?.personal,
    },
    raceBinding(root, profile),
    {
      name: "signature",
      find: oracleField(
        root,
        '[role="region"][aria-label*="Signature"] input[name="fullName"]',
      ),
      answer: [name.firstName, name.middleName, name.lastName]
        .filter(Boolean)
        .join(" "),
    },
  ].filter(Boolean);
  // Re-evaluate unconsumed bindings as the site mounts or replaces address
  // fields. Rule decisions keep their original node and shape for verification.
  const remaining = new Set(bindings);
  const mounted = () =>
    [...remaining]
      .map((binding) => ({
        binding,
        node: binding.find(),
      }))
      .filter((action) => action.node && root.contains(action.node));
  const declared = new Set(mounted().map((action) => action.node));
  const actions = await JobsFormPipeline.planRules(
    ({ node }) =>
      root.contains(node) && !declared.has(node) && !oracleHistoryOwner(node),
  );
  let attachment;
  const resume = resumeInput(root);
  if (
    resume?.files?.length ||
    resume?.closest(".attachment-upload-button--waiting")
  ) {
    actions.push({
      node: resume,
      run: async () => {
        const input = resumeInput(root);
        if (!input) return;
        const result = await JobsFormPipeline.section(
          "resume",
          () => jobsEnsureResume(profile.resumeData, input, canProceed),
          { canProceed },
        );
        if (result?.hold || result === null)
          attachment = {
            ...(result || { hold: "Resume upload failed", manualReview: true }),
            waitForAttachment: true,
          };
      },
    });
  }
  actions.sort(inDocumentOrder);
  const active = () => !attachment && canProceed();
  async function through(boundary = null) {
    while (active()) {
      const first = mounted().sort(inDocumentOrder)[0];
      const useBinding =
        first && (!actions.length || inDocumentOrder(first, actions[0]) < 0);
      const next = useBinding ? first : actions[0];
      if (
        !next ||
        (boundary &&
          root.contains(next.node) &&
          inDocumentOrder(next, { node: boundary }) >= 0)
      )
        break;
      if (useBinding) {
        remaining.delete(first.binding);
        await JobsFormPipeline.bind([first.binding], { canProceed });
        // Country can appear before its dependent address fields.
        if (
          first.binding.name === "country" &&
          profile.addressData?.line1 &&
          first.node.closest('[role="region"][aria-label^="Address"]') &&
          active()
        ) {
          const street = bindings.find(
            (binding) => binding.name === "address1",
          );
          if (remaining.has(street) && !street.find())
            await JobsDOMWait.until(() => !active() || street.find(), {
              root,
              timeout: 3000,
            });
        }
      } else await actions.shift().run();
    }
  }
  const history = await oracleFillHistory(root, profile, active, through);
  await through();
  if (attachment) return attachment;
  if (history !== true)
    return history || { hold: "oracle_history_pending", manualReview: true };
}

function oracleRunApplication({
  setMessage,
  getProfile,
  autofillSettings,
  ctx: context,
}) {
  const structure = JobsPlatformConfig.structure.oracle,
    jobUrl = location.href,
    { visible } = JobsControlFields.create(document);
  let step,
    stopped = false,
    pending = Promise.resolve();
  let lastNextUrl = null;
  const current = (owner) =>
    !stopped &&
    !context?.isInvalid &&
    step === owner &&
    !owner.released &&
    owner.root.isConnected &&
    owner.root.contains(owner.ready) &&
    location.href === owner.url &&
    !readEmailVerification(owner.root) &&
    (!owner.number ||
      (owner.ready.getAttribute("data-section-number") === owner.number &&
        owner.scope.contains(owner.ready) &&
        visible(owner.ready)));
  // The quick import chooser has no input row. Its standard flow link
  // opens the regular application without importing a third-party profile.
  const standardLinks = (root) =>
    [...root.querySelectorAll(structure.standardFlow)].filter(visible);
  function nextButtons(owner) {
    if (owner.chooser) return standardLinks(owner.root);
    const email = oracleJobRoute(owner.url)?.step.toLowerCase() === "email";
    // A one-page application can still advertise multiple numbered sections.
    if (!email && (!owner.number || owner.scope !== owner.ready)) return [];
    const selector = email ? structure.emailNext : structure.sectionNext;
    return [...owner.root.querySelectorAll(selector)].filter(
      (button) =>
        visible(button) &&
        (!email ||
          (button instanceof HTMLButtonElement && button.type === "submit")),
    );
  }
  const run = async (owner) => {
    if (!current(owner)) return;
    const root = owner.root,
      canProceed = () => current(owner);
    // Oracle replaces the footer during validation. Read the live step at
    // preparation, again after filling/review, and at the final click check.
    // Disabled buttons identify a stage but never authorize a click.
    const resolveNavigation = () => {
      const buttons = nextButtons(owner);
      const submit =
        !owner.chooser && JobsPlatformConfig.formStep(document, "oracle", root);
      if (buttons.length) {
        if (buttons.length !== 1 || submit || lastNextUrl === owner.url)
          return { action: "fill", stopBefore: "next" };
        return {
          action: navigationAction(autofillSettings, "next"),
          target: buttons[0],
          stopBefore: "next",
        };
      }
      if (submit?.step === "submit" && lastNextUrl !== owner.url)
        return {
          action: navigationAction(autofillSettings, "submit"),
          target: submit.target,
          stopBefore: "submit",
        };
      return lastNextUrl === owner.url
        ? { action: "fill" }
        : pendingNavigation(autofillSettings);
    };
    const fillPage = (proceed, data) =>
      owner.chooser
        ? Promise.resolve()
        : oracleFillApplication(owner.scope, data, proceed);
    // The first Profile lookup can fail. Retain this step's non-navigating
    // pass for an explicit retry, without capturing the previous Profile.
    const prepare = {
      current: (scope) => current(owner) && scope === root && !owner.chooser,
      fill: fillPage,
    };
    JobsPageSession?.setAutofill(null, prepare);
    setMessage("preparing");
    const profile = await getProfile();
    if (!current(owner)) return;
    JobsSubmissionGuard?.trackManualSubmit(root, structure.manualSubmitText);
    const fill = () =>
      JobsAutomatic.advance({
        root,
        profile,
        ...resolveNavigation(),
        resolveNavigation,
        retry: true,
        setMessage,
        canProceed,
        fill: (proceed) => fillPage(proceed, profile),
      });
    JobsPageSession?.setAutofill(fill, prepare);
    await fill();
  };
  // Oracle can remount a form before the route changes. Do not replay Next.
  const recordNext = (event) => {
    if (
      step &&
      current(step) &&
      nextButtons(step).some((button) => event.composedPath().includes(button))
    )
      lastNextUrl = step.url;
  };
  const release = () => {
    if (step && !step.released) {
      step.released = true;
      JobsAutomatic.release(step.root);
    }
  };
  const check = () => {
    if (stopped || context?.isInvalid) return;
    if (step && !current(step)) release();
    const root = document.querySelector(structure.root);
    if (!root || !JobsJobMatch.same(jobUrl, location.href)) return;
    if (readEmailVerification(root)) return;
    const sections = [
      ...root.querySelectorAll(".apply-flow-section[data-section-number]"),
    ];
    let scope = root,
      number = null,
      ready;
    const links = /\/easy-apply\/?$/i.test(location.pathname)
      ? standardLinks(root)
      : [];
    if (links.length > 1) return;
    const chooser = links.length === 1;
    if (chooser) {
      ready = links[0];
      scope = ready;
    } else if (sections.length) {
      // The resume-import presection shares the first section's number.
      // Paginated forms hide other sections; a one-page form displays them together.
      number = oracleJobRoute(location.href)?.step.match(
        /^section\/(\d+)$/i,
      )?.[1];
      if (!number) return;
      const shown = sections.filter(
        (section) =>
          !section.closest('apply-flow-section[id^="presection-"]') &&
          visible(section),
      );
      const matching = shown.filter(
        (section) => section.getAttribute("data-section-number") === number,
      );
      if (matching.length !== 1) return;
      ready = matching[0];
      scope = ready.closest(".apply-flow-page--one-page") || ready;
      if (shown.some((section) => !scope.contains(section))) return;
    } else {
      ready = document.querySelector(structure.ready);
    }
    if (!ready) return;
    if (number && lastNextUrl !== location.href) lastNextUrl = null;
    // Unnumbered forms may mount under the prior route during sign-in.
    const sameForm =
      root === step?.root &&
      scope === step.scope &&
      ready === step.ready &&
      number === step.number;
    if (sameForm && (location.href === step.url || !step.awaitingRoute)) return;
    if (number) {
      // Contact and address blocks mount independently. When the section
      // declares a contact form, its siblings cannot signal that it is ready.
      const list = ready.querySelector(".apply-flow-page-list");
      const contact = list?.querySelector(
        ".apply-flow-block--personal-information-basic",
      );
      const form = contact && visible(contact) ? contact : list;
      if (
        !form ||
        ![
          ...form.querySelectorAll(
            'input:not([type="hidden"]),textarea,select,button,[role="combobox"],[role="checkbox"],[role="radio"]',
          ),
        ].some(visible)
      )
        return;
    }
    const awaitingRoute =
      !number && !!step && !sameForm && step.url === location.href;
    release();
    const owner = {
      root,
      scope,
      number,
      ready,
      chooser,
      url: location.href,
      released: false,
      awaitingRoute,
    };
    step = owner;
    pending = pending
      .then(() => run(owner))
      .catch((error) => {
        if (current(owner)) reportFailure(setMessage, error);
      });
  };
  const observer = new MutationObserver(check);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "data-section-number",
      "style",
      "hidden",
      "aria-hidden",
      "aria-label",
      "class",
      "inert",
    ],
  });
  document.addEventListener("click", recordNext, true);
  window.addEventListener("jobs:locationchange", check);
  const stop = () => {
    stopped = true;
    observer.disconnect();
    document.removeEventListener("click", recordNext, true);
    window.removeEventListener("jobs:locationchange", check);
    window.removeEventListener("pagehide", stop);
    release();
  };
  context?.onInvalidated?.(stop);
  window.addEventListener("pagehide", stop, { once: true });
  check();
  return pending;
}

export {
  oracleFillContact,
  oracleFillDemographics,
  oracleFillApplication,
  oracleRunApplication,
};
