import {
  pinpointFeatures,
  pinpointForm,
  pinpointHostedDomain,
  pinpointBrandedJobUrl,
} from "./pinpoint-site.js";
import { JobsControlFields } from "./control-fields.js";
import { JobsWorkdayControls } from "./workday-controls.js";
import { JobsAshbySavedControls } from "./ashby-saved-controls.js";
import { ASHBY_FIELD_ERROR } from "./ashby-page-state.js";
import { workdayReceiptPath } from "./receipt-sites.js";
import {
  ashbySubmissionReceipt,
  detectDuplicateApplication,
} from "./receipt-evidence.js";
import { awaitUpload } from "./upload-completion.js";
import { ripplingFieldLabel } from "./rippling-fields.js";
import { oracleHost } from "./oracle-site.js";
import {
  greenhouseHostedRoot,
  greenhouseHostedSubmit,
  greenhouseHostedFeatures,
  greenhouseEpicFeatures,
  greenhouseEpicForm,
  greenhouseEpicPosting,
  greenhouseStandaloneRoot,
} from "./greenhouse-hosted-form.js";
export var JobsPlatformConfig;
let initialized = false;
export const icimsProfileLogin = '[id="PersonProfileFields.Login"]';

export function initializePlatformConfig() {
  if (initialized) return;
  initialized = true;
  (() => {
    const text = (value) =>
      String(value ?? "")
        .replace(/\s+/g, " ")
        .trim();
    const formButtons =
      'button,input[type="submit"],input[type="button"],[role="button"]';
    const applicationSteps = {
      controls: formButtons,
      next: /^(?:next(?: step)?|continue|save and continue|review(?: application)?)$/i,
      submit:
        /^(?:submit(?: (?:my |your )?application)?|send (?:my |your )?application|apply(?: now)?)$/i,
    };
    const workdayListbox =
      'button[aria-haspopup="listbox"],button[data-jobs-component="workday-listbox"]';
    const greenhouseGroup = '[id^="question_"][id$="[]"]';
    const paylocityRecord = (node) =>
      node.closest(
        ".work-history-group,.education-history-group,.reference-group",
      );
    const paylocityScreener = ".editable-screener .form-group";
    const paylocityChoices = paylocityScreener + ".multi-question";
    const workAddress =
      '.work-history-group [data-automation-id^="public-candidate-work-history-address-"]';
    const paylocityAddress = [
      '[data-automation-id="public-site-address"]',
      '[data-automation-id="public-site-reference"]',
      workAddress,
    ].join(",");
    const workAddressDetails =
      workAddress +
      ':is([data-automation-id$="-address-1"],[data-automation-id$="-address-1-input-base"],[data-automation-id$="-county"],[data-automation-id$="-zip"],[data-automation-id$="-postal-code"])';
    const paylocityCaption = (node) =>
      node
        .closest("label")
        ?.querySelector(':scope > [data-automation-id$="-label-span"]');
    const paylocity = {
      fieldScope: paylocityRecord,
      requiredOnlyAutofill: workAddressDetails,
      editableSuggestion:
        'input[role="combobox"][data-automation-id$="-address-1"][aria-controls$="-autocomplete-list"]',
      selectors: paylocityChoices,
      choiceGroup(node) {
        if (
          node.matches(paylocityChoices) &&
          node.querySelector(
            ':scope > .drag-edit-radios > input[type="checkbox"]',
          )
        )
          return { multiple: true, requiredAsGroup: true };
      },
      section(node) {
        const record = paylocityRecord(node);
        if (record) {
          const title = text(
            record.querySelector(".section-heading")?.textContent,
          );
          if (record.matches(".reference-group")) return title || "References";
          const work = record.matches(".work-history-group");
          const heading =
            title || (work ? "Work History" : "Education History");
          const subject = record.querySelector(
            work
              ? 'input[data-automation-id^="workHistoryCompanyName"]'
              : 'input[data-automation-id^="educationHistoryName"]',
          )?.value;
          return [heading, text(subject)]
            .filter(Boolean)
            .join(" — ")
            .slice(0, 300);
        }
        if (node.closest("#pcty-wr-apply-references")) return "References";
        if (node.closest('[data-automation-id="public-site-address"]'))
          return "Applicant address";
      },
      question(node, grouped, ctx) {
        const prompt = node
          .closest(paylocityScreener)
          ?.querySelector(":scope > p > :is(.type-semibold,label)");
        if (prompt) return ctx.textOnly(prompt);
        const control = grouped
          ? node.closest('[role="radiogroup"]') || node
          : node;
        const caption = paylocityCaption(control);
        const groupLabel = node
          .closest(".form-group")
          ?.querySelector(":scope > label");
        return (
          ctx.textOnly(caption) ||
          node.getAttribute("data-for") ||
          ctx.labelled(node) ||
          ctx.textOnly(groupLabel) ||
          undefined
        );
      },
      fieldState(node, ctx) {
        const group = node.closest(".form-group");
        const screener = group?.matches(paylocityScreener);
        const error = group?.querySelector(
          screener ? ":scope > .type-footnote" : ":scope > .type-footnote.show",
        );
        const invalid =
          !!group?.classList.contains("form-error") &&
          !!error &&
          ctx.visible(error) &&
          !!text(error.textContent);
        // Citrus sets native required on the address parts regardless of the
        // posting's policy. Use the application's own marker or rejection.
        if (node.closest(paylocityAddress)) {
          const input = node.matches("input")
            ? node
            : node.querySelector("input");
          // A per-part marker can be rendered by the posting as ::after.
          const caption = paylocityCaption(node);
          const view = ctx.doc.defaultView;
          const suffix =
            caption && view.CSS?.supports?.("selector(::after)")
              ? view.getComputedStyle(caption, "::after").content
              : "";
          const rejected =
            invalid ||
            input?.matches('[aria-invalid="true"]') ||
            !!input?.validity?.customError ||
            node.matches('[aria-invalid="true"]');
          const required =
            !!rejected ||
            !!group?.classList.contains("form-required") ||
            node.matches('[aria-required="true"]') ||
            !!input?.matches('[aria-required="true"]') ||
            /(?:\(required\)|\*)\s*$/i.test(ctx.labelled(input || node)) ||
            /(?:\(required\)|\*)\s*["']?$/i.test(suffix);
          return { required, requiredKnown: true, invalid: !!rejected };
        }
        if (!group) return;
        const prompt = group.querySelector(":scope > p");
        return {
          required:
            group.classList.contains("form-required") ||
            (screener &&
              [...(prompt?.childNodes || [])].some(
                (child) =>
                  child.nodeType === 3 &&
                  text(child.textContent) === "(required)",
              )),
          invalid,
        };
      },
      errorSelector:
        ".form-error > .type-footnote.show,.editable-screener .form-error > .type-footnote",
    };
    const dayforceRecord = (node) =>
      node?.closest(
        'form[test-id="workhistory-record"],form[test-id="educationhistory-record"]',
      );
    function dayforceQuestion(node, label) {
      const record = dayforceRecord(node);
      if (!record || !label) return undefined;
      const section =
        record.getAttribute("test-id") === "workhistory-record"
          ? "Employment History"
          : "Education History";
      const index = record.id.match(/-(\d+)$/)?.[1];
      const prefix =
        section +
        (index === undefined ? "" : " " + (Number(index) + 1)) +
        " — ";
      return label.startsWith(prefix) ? label : prefix + label;
    }
    const dayforce = {
      // Optional blanks are complete; profile bindings may fill known facts,
      // but supplemental AI must not invent work for an unused field.
      optionalSupplement: false,
      // Saving one record removes its inputs before the next editor appears.
      // Its fields must not follow same-named inputs into another record.
      fieldScope: dayforceRecord,
      question: (node, grouped, ctx) =>
        dayforceQuestion(node, ctx.labelled(node)),
      questionContext(row, item) {
        // Component-owned labels need the same section context as native fields.
        const question = dayforceQuestion(
          row?.node,
          row?.public.question || item.question,
        );
        return question ? { question } : {};
      },
    };
    const workday = {
      descriptionBox: '[data-automation-id^="formField-"]',
      upload: (node, run, options) =>
        JobsWorkdayControls.upload(node, run, options),
      // Keep each rating tied to its own language in supplemental questions.
      section(node) {
        const row = node.closest(
          'div[aria-labelledby^="Language-"][aria-labelledby$="-panel"],div[aria-labelledby^="Languages-"][aria-labelledby$="-panel"],div[data-automation-id^="language-"]',
        );
        if (!row) return;
        const number =
          row
            .getAttribute("aria-labelledby")
            ?.match(/^Languages?-(\d+)-panel$/)?.[1] ??
          row
            .getAttribute("data-automation-id")
            ?.match(/^language-(\d+)$/)?.[1];
        if (!number) return;
        const language = row.querySelector(
          'button[name="language"],button[data-automation-id="language"]',
        );
        const selected =
          language &&
          language !== node &&
          JobsControlFields.component(language)?.api.value?.(language);
        return [`Language ${number}`, selected]
          .filter(Boolean)
          .join(" — ")
          .slice(0, 300);
      },
      // Calypso questionnaires render integer questions as standalone text
      // inputs whose onChange strips non-digits; prose questions use textarea.
      // Match the field's own form-kit identity, never its question wording.
      inputType(node) {
        if (!node.matches('input[type="text"]')) return;
        const [section, key, extra] = node.id.split("--");
        const page = {
          primaryQuestionnaire: "applyFlowPrimaryQuestionsPage",
          secondaryQuestionnaire: "applyFlowSecondaryQuestionsPage",
          supplementaryQuestionnaire: "applyFlowSupplementaryQuestionsPage",
        }[section];
        const field = node.closest('[data-automation-id^="formField-"]');
        if (
          !page ||
          !key ||
          extra !== undefined ||
          field?.getAttribute("data-fkit-id") !== node.id ||
          field.getAttribute("data-automation-id") !== `formField-${key}` ||
          !field.closest(`[data-automation-id="${page}"]`)
        )
          return;
        const controls = field.querySelectorAll(
          'input:not([type="hidden"]),textarea,select,[role="combobox"]',
        );
        if (
          controls.length === 1 &&
          controls[0] === node &&
          !node.matches('[role="combobox"],[aria-autocomplete],[aria-haspopup]')
        )
          return "number";
      },
      requiredOnlyAutofill:
        '[data-automation-id="formField-skillsPrompt"],[data-automation-id="formField-skills"]',
      vpsFailure: true,
      readOnlySummary: (node) =>
        !!node?.closest(
          '[data-automation-id="reviewJobApplicationPage"],[data-automation-id="applyFlowReviewPage"]',
        ),
      // Workday's optional blanks are not missing answers. The original profile
      // adapter may fill them, but they do not trigger supplemental AI.
      optionalSupplement: false,
      selectors:
        '[data-automation-id="dateInputWrapper"],fieldset[data-automation-id$="-CheckboxGroup"],button[data-jobs-component="workday-listbox"]',
      errorSelector:
        '[data-automation-id="inputError"],[data-automation-id="inputAlert"],[data-automation-id="errorBanner"]',
      // Workday's VPS page failures can replace the step or live beside it.
      // Read visible error-code text, not hidden previous steps or form values.
      failure(ctx) {
        const doc = ctx.doc;
        if (!doc.body) return null;
        const walker = doc.createTreeWalker(
          doc.body,
          doc.defaultView.NodeFilter.SHOW_TEXT,
        );
        let node;
        while ((node = walker.nextNode())) {
          const code = node.nodeValue.match(
            /\bVPS\|[a-f0-9]{8}-[a-f0-9-]{27,}/i,
          )?.[0];
          const element = node.parentElement;
          if (
            code &&
            element &&
            !element.closest("script,style,template,[data-jobs-diagnostics]") &&
            ctx.visible(element)
          )
            return { node: element, code };
        }
        return null;
      },
      // Newer Workday buttons combine the question, selected value and Required
      // in aria-label. Use the linked caption for answer matching.
      label(node, ctx) {
        if (!node.matches(workdayListbox)) return;
        const owner = node.closest('[data-automation-id^="formField-"]');
        const caption = [...(owner?.querySelectorAll("label") || [])].find(
          (label) => label.htmlFor === node.id,
        );
        if (caption) return ctx.textOnly(caption);
      },
      // The Workday fieldset is one question, including true multi-selects.
      // aria-required on every option requires an answer to the group, not
      // checking every box. Explicit single-choice wording uses radio semantics.
      choiceGroup(node, ctx) {
        if (!node.matches('fieldset[data-automation-id$="-CheckboxGroup"]'))
          return null;
        let owner = node,
          heading = "";
        while (owner && !heading) {
          heading = text(owner.querySelector(":scope > legend")?.textContent);
          owner = owner.parentElement?.closest("fieldset");
        }
        if (!heading) return null;
        const exclusive =
          /\b(?:check|select|choose) (?:only |exactly )?one\b/i.test(heading);
        const subject = node
          .getAttribute("data-automation-id")
          .replace(/-CheckboxGroup$/, "")
          .replace(/([a-z])([A-Z])/g, "$1 $2");
        const group = Array.from(
          node.querySelectorAll('input[type="checkbox"]'),
        ).filter(ctx.visible);
        return exclusive
          ? { exclusive: true, question: subject + " — " + heading, group }
          : { multiple: true, question: heading };
      },
      dateParts(node) {
        if (!node.matches('[data-automation-id="dateInputWrapper"]'))
          return null;
        const parts = ["Month", "Day", "Year"].map((part) => [
          ...node.querySelectorAll(
            `input[data-automation-id="dateSection${part}-input"]`,
          ),
        ]);
        return parts.every((part) => part.length === 1)
          ? parts.map((part) => part[0])
          : null;
      },
    };
    function icimsDateColumnCaption(wrapper, ctx) {
      const cell = /** @type {HTMLTableCellElement?} */ (wrapper.closest("td"));
      const row = cell?.closest("tr");
      const labels = /** @type {HTMLTableRowElement?} */ (
        row?.previousElementSibling
      );
      if (!row || labels?.tagName !== "TR" || row.cells.length < 2) return "";
      const controls = "input,select,textarea,button,[role='combobox']";
      // Some IForms render a separate caption row. Only pair cells when the
      // two rows share a column layout and the previous row is all captions.
      if (
        labels.cells.length !== row.cells.length ||
        [...row.cells].some(
          (item, index) => item.colSpan !== labels.cells[index].colSpan,
        ) ||
        row.parentElement.querySelector(
          ':scope > tr > :is(td,th)[rowspan]:not([rowspan="1"])',
        ) ||
        labels.querySelector(controls) ||
        [...cell.querySelectorAll(controls)].some(
          (item) => !wrapper.contains(item),
        )
      )
        return "";
      return text(ctx.textOnly(labels.cells[cell.cellIndex]));
    }
    const icims = {
      // The portal login belongs to the account step, outside Profile answers.
      skip: (node) => node.matches(icimsProfileLogin),
      descriptionBox:
        ".customFieldContainer,td:not(:has(input[type=radio])),p:not(:has(input[type=radio]))",
      relatedDescription(node) {
        // The built-in privacy checkbox and its notice are separate blocks in
        // the identification form. Employer-added checkboxes have their own prompts.
        if (!node.matches('input[type="checkbox"]#accept_privacy')) return null;
        return node
          .closest("form#enterEmailForm")
          ?.querySelector("#gdpr_legal_text");
      },
      // IForm captions sit in the local prefix or a separate table row.
      // aria-label often contains only an internal key (e.g. FirstName).
      question(node, grouped, ctx) {
        if (node.matches(structure.icims.identifyPhone)) return "Phone Number";
        if (!/^\/forms\/?$/.test(ctx.doc.location.pathname)) return;
        let target = node;
        if (grouped && node.matches('input[type="radio"]') && node.name)
          target =
            [
              ...(node.form || ctx.doc).querySelectorAll('input[type="radio"]'),
            ].find((other) => other.name === node.name) || node;
        const wrapper = target.closest(
          ".customFieldContainer,.iCIMS_Forms_DateOnlyField",
        );
        if (!wrapper) return;
        let caption = "";
        for (
          let owner = wrapper.parentElement, depth = 0;
          owner && !owner.matches("form,body") && depth < 4;
          owner = owner.parentElement, depth++
        ) {
          const range = ctx.doc.createRange();
          range.setStart(owner, 0);
          range.setEndBefore(wrapper);
          const prefix = range.cloneContents();
          if (prefix.querySelector("input,select,textarea,[role='combobox']"))
            break;
          caption = text(ctx.textOnly(prefix));
          if (caption) break;
        }
        if (!caption && wrapper.matches(".iCIMS_Forms_DateOnlyField"))
          caption = icimsDateColumnCaption(wrapper, ctx);
        if (!caption || caption.length > 700) return;
        // Generic City/Name inside education, employer and reference tables
        // must not become the applicant's home city or personal name.
        const identity = [
          node.id,
          node.getAttribute("name"),
          node.getAttribute("aria-label"),
        ].join(" ");
        let section = /(?:^|[_\s])Ref\d/.test(identity)
          ? "PROFESSIONAL REFERENCES"
          : /(?:^|[_\s])(?:Emp|Sup)[A-Z]/.test(identity)
            ? "EMPLOYMENT RECORD"
            : /(?:^|[_\s])Education[A-Z]/.test(identity)
              ? "EDUCATION"
              : "";
        for (
          let owner = wrapper.parentElement;
          !section && owner && !owner.matches("form,body");
          owner = owner.parentElement
        ) {
          const headings = [
            ...owner.querySelectorAll("h1,h2,h3,h4,strong,b"),
          ].filter((item) =>
            /^(?:EDUCATION|EMPLOYMENT RECORD|PROFESSIONAL REFERENCES|CURRENT ADDRESS INFORMATION|PERSONAL|PHONE NUMBERS|POSITION INFORMATION)$/.test(
              text(item.textContent),
            ),
          );
          if (headings.length) {
            section =
              headings.length === 1 ? text(headings[0].textContent) : "IForm";
            break;
          }
        }
        if (
          /^(?:City|Country|State\/Province|Zip|Address|First Name|Last Name|Email|Phone|Company|Start Date|End Date)$/i.test(
            caption,
          ) &&
          !/^(?:CURRENT ADDRESS INFORMATION|PERSONAL|PHONE NUMBERS|POSITION INFORMATION)$/.test(
            section,
          )
        )
          return `${section || "IForm"} — ${caption}`;
        return caption;
      },
      // IForms puts each caption after the control wrapper, outside a label.
      // Stop at the row break/next control rather than collecting all choices.
      label(node, ctx) {
        if (
          !node.matches('input[type="radio"]') ||
          !node.parentElement?.matches(".iCIMS_Forms_RadioGroup") ||
          ctx.linkedText(node)
        )
          return;
        let caption = "";
        for (
          let sibling = node.parentElement.nextSibling;
          sibling;
          sibling = sibling.nextSibling
        ) {
          if (
            sibling.nodeType === 1 &&
            (sibling.matches("br,input,.customFieldContainer") ||
              sibling.querySelector("input"))
          )
            break;
          caption += sibling.textContent || "";
        }
        return text(caption) || undefined;
      },
      radioQuestion(node, label) {
        return node.name === "icims_f_Veteran" &&
          node.parentElement?.matches(".iCIMS_Forms_QVeteran")
          ? "Protected veteran status"
          : label;
      },
      cleanLabel: (label) => label.replace(/^Error\s*:\s*/i, ""),
      required: (node) =>
        node.getAttribute("i_required") === "true" ||
        node.classList.contains("iCIMS_Forms_RequiredField") ||
        (node.matches(structure.icims.identifyPhone) &&
          !!node
            .closest(".country-phone-group")
            ?.querySelector(structure.icims.identifyCountry)),
      // iCIMS renders an anchor as the visible control, backed by a hidden native
      // select. Read the committed selection, not the search input.
      combobox(node) {
        if (!node.matches('a[id$="_icimsDropdown"]')) return null;
        const backing = node.ownerDocument.getElementById(
          node.id.replace(/_icimsDropdown$/, ""),
        );
        if (!backing?.matches('select[icimsdropdown-enabled="1"]')) return null;
        return {
          value:
            backing.value && !["-1", "-999"].includes(backing.value)
              ? text(backing.selectedOptions[0]?.textContent)
              : "",
          seen: [backing],
        };
      },
      errorSelector: ".iCIMS_ErrorMessage,.iCIMS_HasError",
      conditions(rows, ctx) {
        const details = rows.filter(({ node }) =>
          node.matches(
            'select[list="lists.sources"][selectsourcemsg][nosourcemsg]',
          ),
        );
        for (const row of details) {
          const form = row.node.form;
          if (!form) continue;
          // The portal's source handler populates its source-details list.
          // Match the form's controls by their roles in that widget.
          const parents = rows.filter(({ group }) =>
            group.some(
              (node) =>
                node.form === form &&
                node.matches(
                  'select[onchange*="SourceChange("]:has(option[sourceid])',
                ),
            ),
          );
          if (parents.length !== 1) continue;
          const [parent] = parents;
          const parentAnswer = ctx.response(parent)?.response || null;
          const prompt = row.public.question;
          row.public.conditional = {
            prompt,
            active: parentAnswer ? true : null,
            parentQuestion: parent.public.question,
            parentId: parent.public.id,
            parentAnswer,
          };
          row.public.dependsOn = [parent.public.id];
          row.public.dependencyBlocked = !parentAnswer;
          row.public.question = `${parent.public.question} — ${prompt}`;
          row.public.section = [row.public.section, parentAnswer]
            .filter(Boolean)
            .join(" — ");
        }
      },
      questionContext(row) {
        const node = row?.node;
        if (
          row?.public.conditional?.active === true &&
          row.public.options?.some((option) => option.value && option.label)
        )
          return { questionType: "recruiting_source" };
        if (
          !node?.matches(
            '#icims_f_signature.iCIMS_Forms_Qsignature[type="checkbox"]',
          ) ||
          !node.form?.querySelector(
            '.iCIMS_Forms_QVeteran input[name="icims_f_Veteran"]',
          ) ||
          !/VOLUNTARY SELF-IDENTIFICATION OF VETERAN STATUS/i.test(
            node.form.textContent,
          )
        )
          return null;
        return {
          voluntaryVeteranSignature: true,
          signatureName: node.form.querySelector("#icims_f_Name")?.value || "",
        };
      },
    };
    const jazzhr = {
      // The questionnaire's compact answer box also renders its date picker.
      // Keep dates with the calendar adapter and ordinary short answers as text.
      inputType: (node) =>
        node.matches(
          'input.resumator-field.resumator-textfield-small[type="text"][name^="resumator-questionnaire["]:not(.resumator-datepicker):not(.hasDatepicker)',
        )
          ? "number"
          : undefined,
      errorSelector: ".dv_error",
      fieldState(node, ctx) {
        const error =
          node.name &&
          node.getRootNode().getElementById?.("div_error_" + node.name);
        return {
          invalid:
            (jazzhr.inputType(node) === "number" &&
              !!node.value &&
              !/^-?\d+(?:\.\d+)?$/.test(node.value.trim())) ||
            (!!error &&
              error.matches(".dv_error") &&
              ctx.visible(error) &&
              !!text(error.textContent)),
        };
      },
      // JazzHR's jQuery UI calendar uses a text input and the default US format.
      textDate: {
        selector: "input.resumator-datepicker",
        format: "MM/DD/YYYY",
      },
      // These native EEO lists can initially select their first option. The
      // shared rule decides whether its wording is an unanswered default.
      defaultChoice: (node) =>
        node.matches(
          "select#resumator-eeo_gender-value,select#resumator-eeo_race-value",
        ),
      // JazzHR uses a nonempty value for its unanswered placeholder. Share the
      // same interpretation with supplementation, review and readiness.
      placeholder: (option) => option.value === "resumator_no_selection",
    };
    const greenhouse = {
      // Legacy (boards) and current (job-boards) field error text.
      errorSelector: ".field-error-msg,.helper-text--error",
      // React Select points aria-describedby at its placeholder/error, while
      // the actual question text is a sibling keyed by the control's id.
      showRelatedDescription: true,
      relatedDescription(node) {
        if (!node.id) return;
        const help = node
          .getRootNode()
          .getElementById?.(node.id + "-description");
        if (
          help?.matches(".question-description") &&
          help.closest(".field-wrapper") === node.closest(".field-wrapper")
        )
          return help;
      },
      choiceGroup(node) {
        if (
          !node.matches(greenhouseGroup) ||
          node.matches("input,select,textarea")
        )
          return null;
        const options = [...node.querySelectorAll('input[type="checkbox"]')];
        return options.length > 0 &&
          options.every(
            (option) =>
              option.name === node.id || option.id.startsWith(node.id + "_"),
          )
          ? // Native required is repeated on every option, but the page requires
            // an answer to this one question, not every checkbox to be selected.
            { multiple: true, requiredAsGroup: true }
          : null;
      },
      discover(scope) {
        return [
          ...(scope.matches?.(greenhouseGroup) ? [scope] : []),
          ...scope.querySelectorAll(greenhouseGroup),
        ].filter((node) => greenhouse.choiceGroup(node));
      },
      question(node, grouped, ctx) {
        if (!greenhouse.choiceGroup(node)) return;
        const doc = ctx.doc;
        const heading =
          doc.getElementById(node.id + "-label") ||
          [...doc.querySelectorAll("label[for]")].find(
            (label) => label.htmlFor === node.id,
          );
        if (heading) return ctx.textOnly(heading).slice(0, 700);
      },
      // Greenhouse renders a follow-up beside its preceding choice, often even
      // when that choice is No. Keep the full chain as the answer key.
      conditions(rows, ctx) {
        const ordered = [...rows].sort((a, b) =>
          a.node.compareDocumentPosition(b.node) &
          ctx.doc.defaultView.Node.DOCUMENT_POSITION_PRECEDING
            ? 1
            : -1,
        );
        const previous = new Map();
        for (const row of ordered) {
          const owner =
            row.node.closest("form,.application--questions") || ctx.root();
          const parent = previous.get(owner),
            prompt = row.public.question;
          previous.set(owner, row);
          if (!/^question_/.test(row.node.id)) continue;
          const match = prompt.match(/^if\s+(yes|no|other)\b\s*[,.:;-]?\s*/i);
          if (!match) continue;
          const choice =
            parent &&
            JobsControlFields.choiceTypes.includes(parent.public.type);
          const parentAnswer = choice ? ctx.response(parent)?.response : null;
          let active = null;
          if (parent?.public.conditional?.active === false) active = false;
          else if (
            choice &&
            parentAnswer &&
            parent.public.conditional?.active !== null
          ) {
            const selected =
              parent.public.type === "select-multiple"
                ? parentAnswer.split("; ")
                : [parentAnswer];
            const expected = match[1].toLowerCase();
            const labels = selected.map((value) => text(value).toLowerCase());
            // Only explicit Yes/No/Other choices establish these branches.
            active = labels.some(
              (label) =>
                label === expected ||
                (expected === "other" &&
                  /^other\s*\((?:please )?specify\)$/.test(label)),
            );
            if (
              expected !== "other" &&
              !labels.every((label) => /^(yes|no)$/.test(label))
            )
              active = null;
          }
          row.public.conditional = {
            prompt,
            active,
            parentId: choice ? parent.public.id : null,
            parentAnswer,
            parentQuestion: choice ? parent.public.question : null,
          };
          if (choice)
            row.public.question = parent.public.question + " — " + prompt;
          row.public.dependencyBlocked = active !== true;
        }
      },
      questionContext(row, item) {
        return row?.public.conditional ||
          !/^if\s+(?:yes|no|other)\b/i.test(item.question || "")
          ? null
          : {
              conditional: {
                prompt: item.question,
                active: null,
                parentId: null,
                parentAnswer: null,
                parentQuestion: null,
              },
            };
      },
    };
    const ashbyFieldset =
      "fieldset.ashby-application-form-input-checkbox-group";
    const ashbyEducation = ".ashby-application-form-input-education-entry";
    const ashbyConsent = ".ashby-application-form-texting-consent-description";
    // Some Ashby labels target a wrapper (or a missing input id). Stop at
    // the nearest child caption so Education History never labels every child.
    const ashbyTitle = (node) => {
      const wrapped = node.closest(
        "label.ashby-application-form-question-title",
      );
      if (wrapped) return wrapped;
      for (
        let owner = node.matches("fieldset,.ashby-application-form-input-yesno")
          ? node
          : node.parentElement;
        owner;
        owner = owner.parentElement
      ) {
        if (owner.matches(ashbyEducation)) return null;
        const title = owner.querySelector(
          ":scope > .ashby-application-form-question-title",
        );
        if (title) return title;
        if (
          owner.matches(
            "fieldset,.ashby-application-form-field-entry," + ashbyConsent,
          )
        )
          return null;
      }
      return null;
    };
    const ashby = {
      upload: (node, run) => JobsAshbySavedControls?.upload(node, run),
      questionBox: ".ashby-application-form-field-entry",
      questionTitle: ".ashby-application-form-question-title",
      errorSelector: "[data-field-path] > " + ASHBY_FIELD_ERROR,
      cleanLabel: (label) =>
        label.replace(/^Education History\s*—\s*(Still Student\?)$/i, "$1"),
      selectors: ashbyFieldset + ",.ashby-application-form-input-yesno",
      discover: (scope) => (scope.matches?.(ashbyFieldset) ? [scope] : []),
      choiceGroup(node, ctx) {
        if (node.matches(ashbyFieldset)) {
          const boxes = node.querySelectorAll('input[type="checkbox"]');
          // A lone box without an option caption answers the fieldset title.
          if (boxes.length === 1 && !ctx.labelled(boxes[0])) return null;
          return { multiple: true };
        }
        return node.matches(".ashby-application-form-input-yesno")
          ? { yesno: true }
          : null;
      },
      question(node, grouped, ctx) {
        const consent = node.closest(ashbyConsent);
        if (consent) {
          // This nested question owns its prompt, not the phone title above it.
          const prompt = consent.cloneNode(true);
          prompt.querySelectorAll("label").forEach((label) => label.remove());
          return ctx.textOnly(prompt).slice(0, 700);
        }
        if (!node.closest(ashbyEducation)) return;
        const title = ashbyTitle(node);
        if (!title) return "";
        const label = ctx.textOnly(title);
        if (node.matches("select") && /^(Start|End) Date$/i.test(label)) {
          const part = text(node.options[0]?.textContent).match(
            /^(Month|Year)/i,
          )?.[1];
          return part ? `Education ${label.replace(/Date$/i, part)}` : label;
        }
        return label;
      },
      // Only the control's own title determines class-based required status.
      requiredTitle: ashbyTitle,
      // Ashby returns server validation in a separate summary without setting
      // aria-invalid on its still-populated text input. Other alerts are status.
      errorSummary(scope, ctx) {
        const nodes = [
          ...(scope?.querySelectorAll('[role="alert"]') || []),
        ].filter(
          (node) =>
            ctx.visible(node) &&
            /^Your form needs corrections\s*:?$/i.test(
              text(node.querySelector("h2")?.textContent),
            ),
        );
        return {
          nodes,
          titles: nodes.flatMap((node) =>
            [...node.querySelectorAll("li button")].map(
              (button) => button.textContent,
            ),
          ),
        };
      },
      questionContext(row) {
        const entry = row?.node.closest(ashbyEducation);
        const entries = entry
          ?.closest(".ashby-application-form-field-entry")
          ?.querySelectorAll(ashbyEducation);
        const educationIndex = entries ? [...entries].indexOf(entry) : -1;
        return {
          optionMatch: "exact-or-unique-boolean",
          ...(educationIndex >= 0 ? { educationIndex } : {}),
        };
      },
    };
    const breezy = {
      selectors: ".questionnaire-section .multiplechoice",
      // The built-in amount is a text input whose change handler strips prose.
      // Declare its schema without changing the site's control or answer rules.
      inputType: (node) =>
        node.matches('input[ng-model="candidate.salary.salary"]')
          ? "number"
          : undefined,
      // Honeypot inputs are not questions.
      skip: (node) =>
        /^candidate\.hp_/.test(node.getAttribute("ng-model") || "") ||
        (node.matches(".questionnaire-section .multiplechoice") &&
          !node.querySelector('input[type="checkbox"]')),
      label(node, ctx) {
        if (node.matches(".questionnaire-section .option input"))
          return ctx.textOnly(
            node.closest(".option")?.querySelector(":scope > span"),
          );
      },
      question(node, grouped, ctx) {
        if (node.matches('select[ng-model="candidate.salary.period"]'))
          return "Salary period";
        if (node.matches('select[ng-model="candidate.salary.currency"]'))
          return "Salary currency";
        const heading = node
          .closest(".questionnaire-section .question")
          ?.querySelector("h3");
        if (heading) return ctx.textOnly(heading).replace(/\s*\*\s*$/, "");
        if (node.matches('[name="cSummary"],[name="cCoverLetter"]'))
          return node.name === "cSummary"
            ? "Experience summary"
            : "Cover letter";
      },
      // A Yes/No pair rendered as checkboxes is one answer; a checked member
      // satisfies the group's own required validity.
      choiceGroup: (node) =>
        node.matches(".questionnaire-section .multiplechoice") &&
        node.querySelector('input[type="checkbox"]')
          ? { multiple: true, singleYesNo: true, requiredAsGroup: true }
          : null,
      errorSelector: ".error-container .error",
    };
    const lever = {
      fallbackLabel: (node) =>
        node.matches("input[name='org']") ? "Current company" : undefined,
      upload: (node, run) =>
        awaitUpload(node, run, {
          working: ".resume-upload-working",
          success: ".resume-upload-success",
          failure: ".resume-upload-failure,.resume-upload-oversize",
        }),
      // This server response survives field edits until the next native submit.
      // Field-local errors and newly emitted banners remain current errors.
      retainedErrorSelector: ".application-form > .error-message",
      // An explicit multi-select question can include unnamed auxiliary options.
      // Otherwise require same-named choices; independent permissions stay boolean.
      choiceGroup(node) {
        if (!node.matches(".application-field")) return null;
        const options = [...node.querySelectorAll('input[type="checkbox"]')];
        return options.length > 1 &&
          (node.previousElementSibling?.matches(
            ".application-label.multiple-select",
          ) ||
            (options[0].name &&
              options.every((option) => option.name === options[0].name)))
          ? { multiple: true, requiredAsGroup: true }
          : null;
      },
      discover(scope) {
        return [
          ...(scope.matches?.(".application-field") ? [scope] : []),
          ...scope.querySelectorAll(".application-field"),
        ].filter((node) => lever.choiceGroup(node));
      },
      required: (node) => node.matches(".application-field.required-field"),
      // Follow-ups live in adjacent question items within one card's list.
      // Never cross a card heading to borrow another question's answer.
      answerParent(node) {
        const item = node.closest("li.application-question");
        const previous = item?.previousElementSibling;
        return previous?.matches("li.application-question")
          ? previous.querySelector(".application-field")
          : null;
      },
      // Lever places the question beside the field, while each radio's label
      // names only its option. The same structure is used by voluntary surveys.
      question(node, grouped, ctx) {
        const heading =
          node.closest(".application-field")?.previousElementSibling;
        if (heading?.matches(".application-label"))
          return (
            ctx.textOnly(heading.querySelector(".text") || heading) || undefined
          );
      },
      optionalSurvey: (node) =>
        !!node.closest('[id^="countrySurvey"],[id^="eeoSurvey"]'),
    };
    const tesla = {
      teslaCalendar: true,
      phoneInput: "input[name='personal.phone']",
      questionContext(row) {
        if (!row || row.description || row.sharedDescription) return;
        const { node, public: field } = row;
        // The notice dropdown accepts availability too. A notice-only field
        // must never use the applicant's earliest start date.
        if (
          node.name === "legal.legalNoticePeriod" &&
          field.type === "select-one" &&
          field.question.toLowerCase().includes("availability or notice period")
        )
          return { questionType: "start_date" };
        if (
          node.name === "legal.legalUniversityStudent" &&
          field.type === "radio"
        )
          return {
            questionType: "education_attending",
            throughInternship: true,
          };
      },
      // The visible follow-up omits the employer. The control's field key
      // supplies its scope to both recognition and saved-answer matching.
      section(node) {
        if (node.name === "legal.legalFormerTeslaInternOrContractor")
          return node.name
            .slice("legal.legal".length)
            .replace(/([a-z])([A-Z])/g, "$1 $2");
      },
      radioQuestion: (node, label) =>
        text(
          node
            .closest(".tds-form-item")
            ?.querySelector(":scope > label.tds-form-label")?.textContent,
        ) || label,
    };
    // All full-form roots and step navigation selectors live here. Adapters refer
    // to these declarations; field-specific bindings remain in their adapter.
    const structure = {
      avature: {
        steps: {
          controls: formButtons,
          submit: /^(?:submit|send) (?:my |your )?application$/i,
          submitPage: /\/(?:application\w*|jobapplication)\/?$/i,
        },
        root: "form.tpt_wizard",
        nextXPath:
          "//form[contains(concat(' ',normalize-space(@class),' '),' tpt_wizard ')]//button[(@name='next' and normalize-space(.)='Continue') or (@type='submit' and contains(concat(' ',normalize-space(@class),' '),' nextButton ') and normalize-space(.)='Next') or (@name='save' and @type='submit' and contains(concat(' ',normalize-space(@class),' '),' saveButton ') and normalize-space(.)='Continue >')]",
        records: ".datasetField",
        row: ".datasetField__row:not(.datasetField__row--sample)",
        add: ".action--add",
        remove: ".action--remove",
      },
      adp: {
        confirmation: "#vdlContainerFluid .success-message-container",
        root: "#vdlContainerFluid",
        next: "#ja_sv_cw_next_footer_btn",
        submit: "#submitApplication",
      },
      ashby: {
        root: '[aria-labelledby="job-application-form"]',
        submit: "button.ashby-application-form-submit-button",
      },
      bamboohr: {
        confirmation:
          "//*[contains(translate(text(),'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz'), 'application has been submitted') or contains(translate(text(),'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz'), 'application was submitted') or contains(translate(text(),'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz'), 'thanks for applying') or contains(translate(text(),'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz'), 'thank you for applying')]",
        root: "form",
        submitXPath: "//button[contains(., 'Submit Application')]",
      },
      breezy: {
        root: ".application-container",
        next: 'button[ng-click="nextSection()"]',
        submit:
          'button[ng-click="apply()"], form[ng-submit="apply()"] .apply-button button[type="submit"]',
      },
      comeet: {
        confirmation:
          "//p[contains(text(),'Your application has been submitted')]",
        root: "form#applyForm",
        submitXPath: "//button[contains(text(),'Submit')]",
      },
      dayforce: {
        confirmation: "//div[@test-id='success-dayforce-jobs']",
        // Candidate Info has sibling forms; its footer is also outside #jobPostingApplication.
        root: '[test-id="manual-application-dayforce-jobs"]',
        applicationDialog:
          '[role="dialog"][aria-modal="true"]:has([test-id="client-privacy-policy-modal-save-button"])',
        next: "button[test-id='application-next-step']:not([disabled])",
        submit: "button[test-id='application-submit']:not([disabled])",
        reviewXPath: "//button[@test-id='application-submit']",
      },
      dover: {
        confirmation: "//div[contains(text(),'Thanks for applying!')]",
        rootXPath: "//div[contains(text(),'Apply')]/following-sibling::form",
        submit: "button[type='submit']",
      },
      eightfold: {
        confirmation:
          "#form-submission-success-message,[data-test-id='success-form']",
        rootXPath: "//div[@id='apply-form-main-content']",
        formXPath: "//div[contains(@class, 'applyFormContainer')]//form",
        submit: "button[data-test-id='position-apply-button']",
        formSubmit: "[data-test-id='submitApplicationButton']:not([disabled])",
      },
      freshteam: {
        steps: applicationSteps,
        confirmation: "#applicant-success:not(.hide)",
        rootXPath:
          "//div[@id='applicant-form' and contains(@style, 'display: block;')]",
        form: "form",
      },
      greenhouse: {
        confirmationUrl:
          /^(https:\/\/(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io\/[^/]+\/jobs\/\d+)\/confirmation\/?$/,
        embeddedConfirmationUrl:
          /^https:\/\/(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io\/embed\/job_app\/confirmation\/?$/,
        root: "#application-form",
        olderForm: "#application_form",
        olderRoot: "#application",
        hostedRoot: greenhouseHostedRoot,
        formSubmit: greenhouseHostedSubmit,
        submit: ".application--submit button[type='submit']",
        olderSubmit: "#submit_app:not([disabled])",
        olderSubmitAny: "#submit_app",
      },
      gusto: {
        confirmation: "//li[3]//span[contains(text(), 'Thank you')]",
        root: "form#job-applicant-form",
        submit: "input[type='submit']:not([disabled])",
      },
      icims: {
        confirmation:
          "//div[contains(@class, 'iCIMS_SuccessMessage') and (contains(., 'application has been submitted') or contains(., 'application was submitted') or contains(., 'Thank you') or contains(., 'thank you'))]",
        root: "form",
        iformXPath:
          "//form[.//*[contains(@class,'iCIMS_Forms_') or contains(concat(' ',normalize-space(@class),' '),' customFieldContainer ')]]",
        // A packet can repeat the primary control at the top and bottom.
        iformContinue: "form input[type='submit'][name='icims_submit']",
        iformSubmitXPath:
          "(.//input[(@type='button' or @type='submit') and normalize-space(@value)='Submit'] | .//button[normalize-space(.)='Submit'])[last()]",
        nextXPath: "//input[@type='submit' and contains(@class,'Primary')]",
        questionsNext: "#quesp_form_submit_i",
        identifyCountry:
          'form#enterEmailForm .country-phone-group a#dropdown[role="combobox"][aria-required="true"]',
        identifyPhone:
          'form#enterEmailForm .country-phone-group input#phoneNumber[autocomplete="tel-national"]',
        identifyError: "#iCIMS_ErrorMessage_login",
      },
      indeed: {
        root: "form",
        main: "main",
        steps: {
          ...applicationSteps,
          submit: /^(?:submit|send) (?:my |your )?application$/i,
          nextPage: /\/form\/(?:questions|demographic-questions)\//,
          submitPage: /\/form\/review\/?$/,
        },
      },
      jazzhr: {
        submit: "#resumator-submit-resume",
        root: "#resumator-application-form, #resumator_form_wrapper",
      },
      jobvite: {
        confirmation: ".jv-page-applyconfirm",
        root: "form",
        consentRoot: "form[name='consentForm']",
        firstRootXPath:
          "//form[contains(@name, 'applyForm')]//div[contains(@ng-form,'step1')]",
        secondRootXPath:
          "//form[contains(@name, 'applyForm')]//div[contains(@ng-form,'step2')]",
        thirdRootXPath:
          "//form[contains(@name, 'applyForm')]//div[contains(@ng-form,'step3')]",
        next: "div[ng-if='showAcceptReject'] button:not([disabled]),button[aria-label='Next']:not([disabled])",
        submit: "button[aria-label='Send Application']:not([disabled])",
      },
      lever: {
        confirmation: "div.thanks",
        root: "#application-form",
        submit: "#btn-submit",
      },
      oracle: {
        steps: {
          controls: ".apply-flow-pagination__buttons > button",
          submit: /^(?:submit|submit application)$/i,
          submitPage: /\/job\/\d+\/apply(?:\/|$)(?!email(?:\/|$))/i,
        },
        root: "#main",
        ready: "#main .input-row",
        emailNext:
          '.apply-flow__content form:has(input[type="email"][name="primary-email"]) > footer.apply-flow-pagination__buttons > button.apply-flow-pagination__button',
        sectionNext:
          '.apply-flow-pagination__buttons > button[type="button"][data-qa="applyFlowPaginationNextButton"]',
        manualSubmitText: /^(?:submit|submit application)$/i,
      },
      paylocity: {
        confirmation: "#appSubmitResponseDiv",
        confirmationText:
          /\b(?:application (?:has been |was )?(?:successfully (?:submitted|received)|(?:submitted|received) successfully)|thank you for (?:applying|your application))\b/i,
        root: "form",
        // The current application page has no form; one content area holds
        // every step's sections and the footer navigation.
        container: "div.pcty-wr-container",
        infoRoot: "#pcty-wr-apply-info",
        eeoRoot: "#pcty-wr-eeopage",
        reviewRoot: "#pcty-wr-preview-jobapplication",
        next: "button[data-automation-id='btnNext']:not([disabled])",
        submit: "button[data-automation-id='btnSubmit']:not([disabled])",
      },
      phenom: {
        root: "form",
        next: "button.btn-next",
        submit: "button.btn-submit",
      },
      pinpoint: {
        steps: applicationSteps,
        confirmation:
          "//p[contains(text(), 'Your application was received successfully.')]",
        rootXPath: "//form[@id='application-form']",
      },
      polymer: {
        confirmation:
          "//h2[contains(text(),'Your application has been sent!')]",
        root: "#apply form",
        submit: "#apply form button[type='button']",
      },
      rippling: {
        root: "form#job-application-form",
        form: "form",
        submit: "form#job-application-form button[type='submit']",
        formSubmit: "form button[type='submit']:not([disabled])",
      },
      seek: {
        confirmation: "#applicationSent",
        root: "form",
        next: "[data-testid='continue-button']",
        submit: "button[data-testid='review-submit-application']",
      },
      smartrecruiters: {
        confirmation: "oc-success-page-content",
        root: "oc-oneclick-form",
        questionsRoot: "oc-screening-questions",
        back: "[data-test='footer-back']:not([disabled])",
        next: "[data-test='footer-next']:not([disabled])",
        // The legacy SPL fallback may be inside the named footer action.
        // Match that one action once, while retaining distinct-button ambiguity.
        submit:
          "[data-test='footer-submit']:not([disabled]),oc-nav-screening-questions spl-button[type='primary']:not([disabled]):not([data-test='footer-submit'] *)",
      },
      successfactors: {
        confirmation: "#applyConfirmMsg",
        root: "form",
        submitXPath: "//span[@role='button' and contains(@id, 'submitBtn')]",
      },
      tesla: {
        confirmation: "//div[contains(@class, 'Confirmation_')]",
        root: "form",
        personalRoot: "#step--personal",
        jobRoot: "#step--job",
        legalRoot: "#step--legal",
        eeoRoot: "#step--eeo",
        next: "button[name='next']",
        submit: "button[type='submit']:not([name='previous'],[name='next'])",
      },
      tiktok: {
        rootXPath:
          "//div[contains(@class, 'resumeFormPage')]//form[not(ancestor::form)]",
        submit: "button[data-test='applyResumeBtn']",
      },
      ultipro: {
        confirmation: "#ApplicationSubmitted",
        rootXPath: "//div[@id='OpportunityApply']",
        submitHost: '[data-automation="btn-submit"]',
        submitInner: "button",
      },
      workable: {
        confirmation: '[data-ui="successful-submit"]',
        rootXPath: "//form[@data-ui='application-form']",
        submit: "[data-ui='apply-button']:not([disabled])",
      },
      workday: {
        // Workday's provider chooser precedes the email account form. These
        // controls are observed entry points, never application questions.
        signInProviders: {
          email: 'button[data-automation-id="SignInWithEmailButton"]',
          google: 'button[data-automation-id="GoogleSignInButton"]',
          linkedin: 'button[data-automation-id="LinkedInSignInButton"]',
        },
        signInChoices:
          'button[data-automation-id="SignInWithEmailButton"],button[data-automation-id="GoogleSignInButton"],button[data-automation-id="LinkedInSignInButton"]',
        // Observed public account forms: the visible click_filter precedes an
        // aria-hidden button. Keep the button as a fallback, not a visibility exception.
        signInControl:
          '[data-automation-id="click_filter"]:has(~ [data-automation-id="signInSubmitButton"]),button[data-automation-id="signInSubmitButton"]',
        createAccountControl:
          '[data-automation-id="click_filter"]:has(~ [data-automation-id="createAccountSubmitButton"]),button[data-automation-id="createAccountSubmitButton"]',
        signInLink: 'button[data-automation-id="signInLink"]',
        createAccountLink: 'button[data-automation-id="createAccountLink"]',
        // The official receipt after Submit: an "Application Submitted" dialog
        // over Candidate Home, whose URL no longer names the posting. The
        // worker attributes it only to this tab's own recent submit attempt.
        submittedNotice: {
          url: workdayReceiptPath,
          marker: /submitted|applying|successfully applied|received/i,
          candidates:
            '[role="dialog"] :is(h1,h2,h3,h4,[role="heading"],[data-automation-id]),[aria-modal="true"] :is(h1,h2,h3,h4,[role="heading"],[data-automation-id])',
          exclude:
            '[data-jobs-ui],[data-jobs-owner],script,style,textarea,[contenteditable],[data-automation-id="jobPostingDescription"]',
          text: /^(?:application submitted|thank you for applying|thanks for applying|your application (?:has been|was) (?:submitted|received)|you(?: have|'ve) successfully applied|application received)[.!]?$/i,
        },
        appliedStatus: {
          url: /\/job\/(?:[^/]+\/)?[^/]*_[A-Za-z0-9-]+(?:\/.*)?$/,
          candidates:
            'button,[role="button"],[role="alert"],[role="status"],p,span,div,li,[data-automation-id]',
          exclude:
            '[data-jobs-ui],[data-jobs-owner],script,style,textarea,[contenteditable],nav,[data-automation-id="jobPostingDescription"],[data-automation-id*="similarJob"],[data-automation-id*="SimilarJob"],[data-automation-id*="jobResult"],[data-automation-id="candidateHomePage"]',
          marker: /applied/i,
          text: /^(?:you(?: have|'ve)? already applied (?:to|for) (?:this|the) (?:job|position)|you applied for this job on (?:January|February|March|April|May|June|July|August|September|October|November|December) (?:[1-9]|[12]\d|3[01]), \d{4})[.!]?$/i,
          badge: /^applied[.!]?$/i,
          badgeControl:
            'button,[role="button"],[data-automation-id="alreadyApplied"],[data-automation-id="appliedLabel"]',
          postingHeading:
            '[data-automation-id="jobPostingHeader"],[data-automation-id="jobTitleHeading"]',
        },
        modernFlow: (doc) =>
          !!doc.querySelector('[data-automation-id="ApplyFlowPage"]'),
        root: '[data-automation-id="ApplyFlowPage"],[data-automation-id="applyFlowPage"]',
        reviewRoot:
          "[data-automation-id='reviewJobApplicationPage'],[data-automation-id='applyFlowReviewPage']",
        next: "button[data-automation-id='bottom-navigation-next-button'],button[data-automation-id='pageFooterNextButton']",
        nextEnabled:
          "button[data-automation-id='bottom-navigation-next-button']:not([disabled]),button[data-automation-id='pageFooterNextButton']:not([disabled])",
        resumeRootXPath:
          "//*[@data-automation-id='quickApplyPage' or @data-automation-id='applyFlowAutoFillPage']",
        infoRootXPath:
          "//*[@data-automation-id='contactInformationPage' or @data-automation-id='applyFlowMyInfoPage']",
        experienceRootXPath:
          "//*[@data-automation-id='myExperiencePage' or @data-automation-id='applyFlowMyExpPage']",
        firstQuestionsRootXPath:
          "//*[@data-automation-id='primaryQuestionnairePage' or @data-automation-id='applyFlowPrimaryQuestionsPage']",
        secondQuestionsRootXPath:
          "//*[@data-automation-id='secondaryQuestionnairePage' or @data-automation-id='applyFlowSecondaryQuestionsPage' or @data-automation-id='applyFlowSupplementaryQuestionsPage']",
        disclosuresRootXPath:
          "//*[@data-automation-id='voluntaryDisclosuresPage' or @data-automation-id='applyFlowVoluntaryDisclosuresPage']",
        identityRootXPath:
          "//*[@data-automation-id='selfIdentificationPage' or @data-automation-id='applyFlowSelfIdentifyPage']",
        reviewRootXPath:
          "//*[@data-automation-id='reviewJobApplicationPage' or @data-automation-id='applyFlowReviewPage']",
      },
    };
    for (const entry of Object.values(structure)) Object.freeze(entry);
    Object.freeze(structure);
    // A named Eightfold question can use a native fieldset or ARIA group
    // instead of the separate checkBoxGroup widget.
    const eightfoldCheckGroup = 'fieldset,[role="group"]';
    const eightfold = {
      selectors: eightfoldCheckGroup,
      choiceGroup(node, ctx) {
        if (!node.matches(eightfoldCheckGroup)) return null;
        const question =
          ctx.textOnly(node.querySelector(":scope > legend")) ||
          ctx.labelled(node);
        if (!/\b(?:select|choose|check) (?:any|all)\b/i.test(question))
          return null;
        const controls = [
          ...node.querySelectorAll(
            'input:not([type="hidden"]),textarea,select,button,[role="checkbox"],[role="radio"],[role="combobox"]',
          ),
        ].filter(ctx.visible);
        // A required checkbox has its own constraint, even with a shared name.
        if (
          controls.length < 2 ||
          controls.some(
            (control) =>
              !control.matches('input[type="checkbox"]') ||
              control.closest(eightfoldCheckGroup) !== node ||
              control.matches('[required],[aria-required="true"]'),
          )
        )
          return null;
        return { multiple: true, question };
      },
    };
    const entries = /** @type {Array<[string,RegExp,object]>} */ ([
      ["dayforce", /(^|\.)dayforcehcm\.com$/, dayforce],
      ["paylocity", /(^|\.)paylocity\.com$/, paylocity],
      ["eightfold", /(^|\.)eightfold\.ai$/, eightfold],
      ["workday", /\.(myworkdayjobs|myworkdaysite)\.com$/, workday],
      ["icims", /(^|\.)icims\.com$/, icims],
      ["jazzhr", /(^|\.)(applytojob|theresumator)\.com$/, jazzhr],
      [
        "jobvite",
        /^jobs\.jobvite\.com$/,
        {
          selectors: "fieldset.jv-input-group",
          choiceGroup(node, ctx) {
            if (!node.matches("fieldset.jv-input-group")) return null;
            // Jobvite shows the label and its icon; the native radio holds the value.
            const group = Array.from(
              node.querySelectorAll(
                ':scope > label.jv-input-group-row > input[type="radio"]',
              ),
            ).filter(
              (input) =>
                ctx.visible(input.parentElement) &&
                (!input.matches(":disabled") || input.checked),
            );
            return group.length ? { exclusive: true, group } : null;
          },
          section(node) {
            for (
              let item = node.closest(".jv-prescreen-element");
              item;
              item = item.previousElementSibling
            ) {
              if (item.matches(".jv-prescreen-element-sectiontitle"))
                return text(item.querySelector("h4")?.textContent);
            }
          },
        },
      ],
      ["greenhouse", /(^|\.)greenhouse\.io$/, greenhouse],
      ["ashby", /^jobs\.ashbyhq\.com$/, ashby],
      [
        "rippling",
        /^ats\.rippling\.com$/,
        {
          label: ripplingFieldLabel,
          fallbackLabel: (node) =>
            node.matches("input[data-input='current_company']")
              ? "Current company"
              : undefined,
        },
      ],
      [
        "dover",
        /^(?:jobs\.dover\.com|app\.dover\.(?:com|io))$/,
        {
          errorSelector: ".MuiFormHelperText-root.Mui-error",
          question(node, grouped, ctx) {
            if (grouped || !node.matches("input,textarea")) return;
            const semantic = ctx.labelled(node);
            if (semantic) return semantic.slice(0, 700);
            // Dover renders a caption beside its Material UI text field
            // without an HTML label or an ARIA reference.
            const caption =
              node.closest(".MuiTextField-root")?.previousElementSibling;
            if (
              caption?.matches('[class*="styles__FormLabel-"]') &&
              ctx.visible(caption)
            )
              return ctx.textOnly(caption).slice(0, 700) || undefined;
          },
        },
      ],
      [
        "smartrecruiters",
        /(^|\.)smartrecruiters\.com$/,
        {
          fieldScope: (node) =>
            node.closest("oc-experience-entry,oc-education-entry"),
          fieldRoots: (scope) =>
            [...scope.querySelectorAll("sr-screening-questions-form")]
              .map((node) => node.shadowRoot)
              .filter(Boolean),
        },
      ],
      ["breezy", /\.breezy\.hr$/, breezy],
      [
        "bamboohr",
        /(^|\.)bamboohr\.com$/,
        {
          textDate: {
            selector:
              '.fabInternal-DatePickerInput input[placeholder="mm/dd/yyyy" i]',
            format: "MM/DD/YYYY",
          },
        },
      ],
      [
        "workable",
        /^apply\.workable\.com$/,
        {
          // Each visible option's accessible name includes the question too.
          // Its nested label holds just the actual answer caption.
          label(node, ctx) {
            if (node.matches('[role="radio"][data-ui="option"]')) {
              const label = node.querySelector("label");
              if (label) return ctx.textOnly(label);
            }
          },
          textDate: {
            selector: 'input[name="start_date"],input[name="end_date"]',
            type: "month",
            format: "MM/YYYY",
          },
        },
      ],
      ["lever", /^jobs(?:\.[a-z]+)?\.lever\.co$/, lever],
      ["tesla", /(^|\.)tesla\.com$/, tesla],
    ]).map(([id, host, features]) =>
      Object.freeze({ id, host, features: Object.freeze({ id, ...features }) }),
    );
    const generic = Object.freeze({ id: "generic" });
    const epicGreenhouse = Object.freeze({
      id: "greenhouse",
      ...greenhouse,
      ...greenhouseEpicFeatures,
    });
    const hostedGreenhouse = Object.freeze({
      id: "greenhouse",
      ...greenhouse,
      ...greenhouseHostedFeatures,
    });
    const avature = Object.freeze({
      id: "avature",
      defaultChoice: (node) => node.matches("select.WizardFieldInput"),
      optionalSupplement: false,
      questionBox: ".fieldSpec",
      descriptionBox: ".fieldSpec",
      questionTitle: ".WizardFieldLabel",
      fieldScope: (node) => node.closest(".datasetField__row"),
      question(node, grouped, ctx) {
        const field = node.closest(".fieldSpec");
        const title = field?.querySelector(".WizardFieldLabel");
        if (title?.matches(".WizardEmptyLabel")) {
          const prompt = field?.querySelector(".WizardFieldDescription");
          if (ctx.visible(prompt)) return ctx.textOnly(prompt) || undefined;
        }
        return ctx.textOnly(title) || undefined;
      },
      errorSummary(scope, ctx) {
        // Avature can reject the step without marking any surviving controls.
        const banner =
          scope &&
          find(
            scope.ownerDocument,
            "//*[self::p or self::span or self::div or @role='alert'][starts-with(normalize-space(.), 'There are some errors, please correct them.')]",
          ).findLast(ctx.visible);
        return { nodes: banner ? [banner] : [], titles: [] };
      },
      questionContext(row) {
        const entry = row.node.closest(".datasetField__row");
        const section = row.node.closest("fieldset.Section");
        const heading = text(
          section?.querySelector(".Separator .WizardFieldLabel")?.textContent,
        );
        return entry && heading
          ? { question: heading + " — " + row.public.question }
          : {};
      },
      skip: (node) => !!node.closest(".datasetField__row--sample"),
    });
    const oracleCheckGroup =
      '.apply-flow-block--disqualification-questions .input-row--radiogroup[role="group"][aria-labelledby]';
    const oracle = Object.freeze({
      id: "oracle",
      selectors: oracleCheckGroup,
      errorSelector: ".input-row__validation",
      // Some Oracle text controls only reveal their numeric validator on blur.
      inputType(node, question) {
        if (
          node.type !== "text" ||
          !node.matches('.input-row input:not([role="combobox"])')
        )
          return;
        if (/^length of willing to relocate\s*[?:*]*$/i.test(text(question)))
          return "integer";
        if (
          node.matches(
            ".apply-flow-block--extra-information .input-row--text input.input-row__control",
          ) &&
          /^(?:what is |(?:please )?(?:enter|provide) )?(?:your )?(?:(?:expected|desired|requested|minimum|maximum) )?hourly (?:pay rate|rate|wage|pay)\s*[?:*]*$/i.test(
            text(question),
          )
        )
          return "number";
      },
      // This skeleton replaces one picker while its initial value loads.
      loadingField(node) {
        const picker = node.closest(".cx-select-container");
        return node.matches(".cx-select--loading") &&
          picker &&
          !picker.querySelector("input")
          ? picker
          : null;
      },
      choiceGroup(node, ctx) {
        if (!node.matches(oracleCheckGroup)) return null;
        const controls = [
          ...node.querySelectorAll(
            'input:not([type="hidden"]),textarea,select,button',
          ),
        ];
        if (
          controls.length < 2 ||
          controls.some(
            (input) =>
              !input.matches('input[type="checkbox"]') ||
              input.required ||
              input.getAttribute("aria-required") === "true" ||
              input.closest('[role="group"]') !== node,
          )
        )
          return null;
        return {
          multiple: true,
          requiredAsGroup: true,
          question: ctx.labelled(node),
        };
      },
    });
    function detect(doc) {
      if (doc?.querySelector("form.tpt_wizard .WizardFieldInput"))
        return avature;
      if (
        greenhouseEpicPosting(doc?.URL) &&
        doc.querySelector(greenhouseEpicForm)
      )
        return epicGreenhouse;
      if (doc?.querySelector(greenhouseStandaloneRoot)) return hostedGreenhouse;
      const hostname = doc?.location?.hostname || "";
      if (oracleHost(hostname)) return oracle;
      if (
        pinpointHostedDomain(hostname) ||
        pinpointBrandedJobUrl(doc?.URL) ||
        pinpointForm(doc)
      )
        return pinpointFeatures;
      return (
        entries.find((entry) => entry.host.test(hostname))?.features || generic
      );
    }
    const fallbackRoots = 'form,[role="form"]';
    const rootKeys = {
      indeed: ["root", "main"],
      greenhouse: ["hostedRoot", "root", "olderForm", "olderRoot"],
      eightfold: ["rootXPath", "formXPath"],
      paylocity: ["root", "container"],
      smartrecruiters: ["root", "questionsRoot"],
    };
    function visible(node) {
      if (
        !node?.isConnected ||
        node.closest('[hidden],[inert],[aria-hidden="true"]')
      )
        return false;
      const view = node.ownerDocument.defaultView;
      for (
        let current = node;
        current?.nodeType === 1;
        current = current.parentElement
      ) {
        const style = view.getComputedStyle(current);
        if (style.display === "none" || style.visibility === "hidden")
          return false;
      }
      return true;
    }
    function find(doc, selector) {
      if (!selector) return [];
      if (!selector.startsWith("/") && !selector.startsWith("("))
        return [...doc.querySelectorAll(selector)];
      const result = doc.evaluate(
        selector,
        doc,
        null,
        doc.defaultView.XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
        null,
      );
      return Array.from({ length: result.snapshotLength }, (_, i) =>
        result.snapshotItem(i),
      );
    }
    function confirmation(doc, platform) {
      if (platform === "ashby")
        return ashbySubmissionReceipt(doc)?.node || null;
      const config = structure[platform];
      return (
        find(doc, config?.confirmation)
          .filter(visible)
          .find(
            (node) =>
              !config.confirmationText ||
              config.confirmationText.test(text(node.textContent)),
          ) || null
      );
    }
    function appliedStatus(doc, platform = detect(doc).id) {
      if (platform === "ashby" || platform === "lever")
        return detectDuplicateApplication(doc);
      const config = structure[platform]?.appliedStatus;
      if (!config || !config.url.test(doc.location.pathname)) return null;
      // Mutation observers call this for every page change. Every receipt and
      // badge contains the marker, so text without it cannot match; the text
      // tests also run before the computed-style walk over an element.
      if (!config.marker.test(doc.documentElement?.textContent || ""))
        return null;
      for (const node of doc.querySelectorAll(config.candidates)) {
        const raw = node.textContent;
        if (!config.marker.test(raw) || node.closest(config.exclude)) continue;
        const quote = text(raw);
        if (quote.length > 150) continue;
        const badge =
          config.badge.test(quote) &&
          node.matches(config.badgeControl) &&
          !!doc.querySelector(config.postingHeading);
        if ((!config.text.test(quote) && !badge) || !visible(node)) continue;
        // A recommendation/card for another job cannot confirm the current URL.
        const card = node.closest('article,[data-automation-id="jobCard"]');
        if (card) continue;
        let transparent = false;
        for (let current = node; current; current = current.parentElement)
          if (doc.defaultView.getComputedStyle(current).opacity === "0")
            transparent = true;
        if (transparent) continue;
        return { quote, node };
      }
      return null;
    }
    // A visible, short receipt heading declared by the platform. It proves only
    // that this document shows a receipt; the worker decides whose it is.
    function submittedNotice(doc, platform = detect(doc).id) {
      const config = structure[platform]?.submittedNotice;
      if (
        !config ||
        (config.url && !config.url.test(doc.location.pathname)) ||
        !config.marker.test(doc.documentElement?.textContent || "")
      )
        return null;
      for (const node of doc.querySelectorAll(config.candidates)) {
        if (node.closest(config.exclude)) continue;
        const quote = text(node.textContent);
        if (quote.length > 80 || !config.text.test(quote) || !visible(node))
          continue;
        return { quote, node };
      }
      return null;
    }
    function roots(doc, platform) {
      const config = structure[platform];
      const keys = rootKeys[platform] || ["root", "rootXPath"];
      for (const key of keys) {
        const matches = find(doc, config?.[key]).filter(visible);
        if (matches.length) return matches;
      }
      // A known form disappearing does not authorize a newsletter/login form.
      return config
        ? []
        : [...doc.querySelectorAll(fallbackRoots)].filter(visible);
    }
    // Mutation consumers can notice a newly inserted form without rescanning the
    // whole document for unrelated animation outside the existing form.
    function containsRoot(node, platform) {
      if (!node || node.nodeType !== 1) return false;
      const config = structure[platform];
      const selectors = (rootKeys[platform] || ["root", "rootXPath"])
        .map((key) => config?.[key])
        .filter(Boolean);
      return [...selectors, fallbackRoots].some((selector) => {
        if (!selector.startsWith("/") && !selector.startsWith("("))
          return node.matches(selector) || !!node.querySelector(selector);
        return find(node.ownerDocument, selector).some(
          (root) => node === root || node.contains(root),
        );
      });
    }
    function root(doc, platform, owned = null) {
      const matches = roots(doc, platform);
      if (
        owned &&
        visible(owned) &&
        matches.some((node) => node === owned || node.contains(owned))
      )
        return owned;
      return matches.length === 1 ? matches[0] : null;
    }
    function applicationDialogSelector(scope) {
      const config = structure[detect(scope?.ownerDocument).id];
      return config?.applicationDialog && scope?.closest?.(config.root)
        ? config.applicationDialog
        : null;
    }
    function applicationDialog(scope) {
      const node = find(
        scope?.ownerDocument,
        applicationDialogSelector(scope),
      ).find(visible);
      if (!node) return null;
      const heading = node.ownerDocument.getElementById(
        node.getAttribute("aria-labelledby") || "",
      );
      return {
        node,
        title: text(node.contains(heading) ? heading.textContent : ""),
      };
    }
    function watchApplicationDialog(scope, changed) {
      if (!applicationDialogSelector(scope)) return () => {};
      let previous = applicationDialog(scope);
      const observer = new scope.ownerDocument.defaultView.MutationObserver(
        () => {
          const current = applicationDialog(scope);
          if (
            previous?.node === current?.node &&
            previous?.title === current?.title
          )
            return;
          previous = current;
          changed();
        },
      );
      observer.observe(scope.ownerDocument.documentElement, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
          "class",
          "style",
          "aria-hidden",
          "aria-modal",
          "hidden",
          "inert",
        ],
      });
      return () => observer.disconnect();
    }
    // Re-read at use time: conditional steps replace buttons and change disabled
    // state. A page with two equally valid buttons is ambiguous, not first-match.
    function navigationCandidates(
      doc,
      platform,
      action,
      owned = null,
      includeDisabled = false,
    ) {
      const config = structure[platform];
      if (!config || !["next", "submit"].includes(action)) return [];
      let selectors =
        action === "next"
          ? [config.next, config.nextXPath, config.questionsNext]
          : [
              config.submit,
              config.submitXPath,
              config.olderSubmit,
              config.formSubmit,
            ];
      if (platform === "workday") {
        const review = find(doc, config.reviewRoot).some(visible);
        // Final submission is owned by the adapter's explicit review pipeline.
        // Merely observing the shared footer must not create submit authority.
        selectors = !review && action === "next" ? [config.next] : [];
      }
      let nodes = selectors.flatMap((selector) => find(doc, selector));
      if (platform === "ultipro" && action === "submit")
        nodes = find(doc, config.submitHost).flatMap((host) => [
          ...(host.shadowRoot?.querySelectorAll(config.submitInner) || []),
        ]);
      const owner = root(doc, platform, owned);
      const steps = config.steps;
      if (
        owner &&
        steps?.[action] &&
        (!steps[action + "Page"] ||
          steps[action + "Page"].test(doc.location.pathname))
      ) {
        const caption = (node) =>
          text(
            node.getAttribute("aria-label") ||
              (node.tagName === "INPUT" ? node.value : node.textContent),
          );
        nodes.push(
          ...[...owner.querySelectorAll(steps.controls)].filter(
            (node) =>
              !node.closest(
                '[role="dialog"],dialog,[data-jobs-ui],[data-jobs-owner]',
              ) &&
              (!node.form ||
                owner.contains(node.form) ||
                node.form === owner ||
                node.form.contains(owner)) &&
              steps[action].test(caption(node)),
          ),
        );
      }
      const candidates = [...new Set(nodes)].filter(
        (node) =>
          owner &&
          (owner.contains(node) || owner.contains(node.getRootNode()?.host)) &&
          visible(node) &&
          (includeDisabled ||
            (!node.disabled && node.getAttribute("aria-disabled") !== "true")),
      );
      return candidates;
    }
    function navigation(doc, platform, action, owned = null) {
      const candidates = navigationCandidates(doc, platform, action, owned);
      return candidates.length === 1 ? candidates[0] : null;
    }

    function formStep(doc, platform, owned) {
      const next = navigationCandidates(doc, platform, "next", owned, true);
      const submit = navigationCandidates(doc, platform, "submit", owned, true);
      if (next.length + submit.length !== 1) return null;
      return next.length
        ? { step: "next", target: next[0] }
        : { step: "submit", target: submit[0] };
    }
    JobsPlatformConfig = Object.freeze({
      detect,
      structure,
      root,
      roots,
      applicationDialog,
      watchApplicationDialog,
      navigation,
      formStep,
      confirmation,
      appliedStatus,
      submittedNotice,
      containsRoot,
    });
  })();
}
