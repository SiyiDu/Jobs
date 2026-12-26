import { verifyOracleTimeline } from "../../../src/custom/oracle-site.js";
import { historyFields, addressFields } from "./profile-fields.js";
import { educationHistory } from "../../../src/custom/education-history.js";
import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import { JobsOptionMatch } from "../../../src/custom/option-match.js";
import { JobsFormPipeline } from "../../../src/custom/form-pipeline.js";
import {
  JobsControlFields,
  inDocumentOrder,
} from "../../../src/custom/control-fields.js";
import { JobsPageActions } from "../../../src/custom/page-actions.js";
import { controlVisibility } from "../../../src/custom/control-visibility.js";
import { JobsDOMWait } from "../../../src/custom/dom-wait.js";
import { JobsDiagnostics } from "../../../src/custom/diagnostics.js";
import { JobsOracleControls } from "../../../src/custom/oracle-controls.js";
import {
  oracleCard,
  oracleEditorMatch,
  oracleMonths as months,
  oracleSaved,
  oracleSkillSpec,
  oracleStillMissing,
  oracleTimelineCard,
  planOracleRecords,
} from "../../../src/custom/oracle-records.js";
// A field of this scope, named by its selector.
function historyBinding(scope, name, selector, answer) {
  return { name, find: () => scope.querySelector(selector), answer };
}
const schoolSelector = ':is(input,textarea)[name="educationalEstablishment"]';
// A month field is a month list and a year box ("2021-09" -> September, 2021).
function oracleMonthBindings(scope, name, answer) {
  const match = String(answer || "").match(/^(\d{4})-(\d{2})(?:-\d{2})?$/);
  if (!match || +match[2] < 1 || +match[2] > 12) return [];
  return [
    historyBinding(
      scope,
      name + "-month",
      `input[name="${name}"][id^="month-"]`,
      months[+match[2] - 1],
    ),
    historyBinding(
      scope,
      name + "-year",
      `input[name="${name}"][id^="year-"]`,
      match[1],
    ),
  ];
}
function educationTarget(entry) {
  const { end, attending, graduated, conflict } = educationHistory(entry);
  const projected = attending === true || graduated === false;
  return {
    graduated,
    attendanceEnd: conflict ? undefined : entry.endDate || end,
    dateName: projected ? "projectedCompletionDate" : "dateAcquired",
    dateValue: projected
      ? end
      : graduated === true
        ? entry.graduationDate
        : undefined,
  };
}
export async function oracleFillHistoryEntry(
  region,
  label,
  entry,
  canProceed = () => true,
  reviewFields = null,
) {
  const reader = JobsControlFields.create(document, () => region),
    answers = JobsProfileAnswers,
    location = answers.historyLocation(entry),
    question = (text) => () =>
      reader.scan().find((row) => row.public.question === text)?.node;
  const bind = async (bindings) => {
    // Resolve each control after its predecessors. Degree and current-job
    // changes can replace controls or reveal a different set of dates.
    let count = 0;
    const ordered = bindings.map((binding) => ({
      binding,
      node: binding.find(),
    }));
    // Fields revealed by an earlier choice are looked up again below.
    ordered.sort((a, b) =>
      a.node && b.node
        ? inDocumentOrder(a, b)
        : Number(!!b.node) - Number(!!a.node),
    );
    for (const { binding } of ordered) {
      if (!canProceed()) return false;
      const node = binding.find();
      if (!node || (binding.checked === undefined && !binding.answer)) continue;
      let unconfirmed = false;
      const [written] = await JobsFormPipeline.bind([binding], {
        canProceed,
        onWrite: (_, result) => {
          unconfirmed = result.reason === "not committed";
        },
      });
      if (!written) {
        // A catalog selection can close or replace the picker before the
        // click is acknowledged. Only trust the current closed model value.
        const liveNode = binding.find();
        const field = liveNode && reader.field(liveNode)?.public;
        if (
          label === "Languages" &&
          binding.name === "language" &&
          unconfirmed &&
          canProceed() &&
          field?.supported &&
          field?.filled &&
          !field.invalid &&
          liveNode.getAttribute("aria-expanded") !== "true" &&
          JobsOracleControls.isControl(liveNode) &&
          JobsOracleControls.value(liveNode) === entry.language
        ) {
          count++;
          continue;
        }
        // A remote taxonomy can omit a subject. Only an explicitly optional,
        // empty, dismissed catalog is allowed to stay blank.
        if (
          binding.name === "major" &&
          field?.requiredKnown &&
          !field.required &&
          !field.invalid &&
          !liveNode.value &&
          JobsOracleControls.catalogMiss(liveNode)
        )
          continue;
        // A rejected required picker in an owned entry can be corrected in
        // review. Continue the other bindings, retaining the identity check
        // before Save. Skill catalog misses have their own candidate loop.
        if (
          label !== "Skills" &&
          field?.required &&
          field.supported &&
          JobsControlFields.blocksCompletion(field) &&
          canProceed()
        ) {
          count++;
          continue;
        }
        if (
          reviewFields &&
          label !== "Skills" &&
          field?.supported &&
          !field.filled &&
          canProceed() &&
          region.contains(liveNode) &&
          (!liveNode.value || JobsOracleControls.isDefault(liveNode))
        ) {
          reviewFields.push({
            node: liveNode,
            reason: "网站没有接受这项履历信息，请确认。",
          });
          count++;
          continue;
        }
        return false;
      }
      count++;
    }
    return count > 0;
  };
  if (label === "Skills")
    return bind([
      historyBinding(
        region,
        "skill",
        'input[name="skills"]',
        oracleSkillSpec(entry.skill),
      ),
    ]);
  const fields = historyFields(entry),
    geo = addressFields(location);
  const find = (selector) => () => region.querySelector(selector);
  if (label === "Education") {
    const { dateName, dateValue, graduated, attendanceEnd } =
      educationTarget(entry);
    const school = find(schoolSelector);
    return bind([
      // The shared degree rule over this list's own options (subtype, then level).
      {
        name: "degree",
        find: () =>
          region.querySelector(
            'input[name="contentItemId"], [role="radiogroup"][aria-label="Degree"]',
          ) || question("Degree")(),
        answer: entry.degree && answers.degreeSpec(entry),
      },
      fields.major(find('input[name="major"]')),
      school()?.matches('[role="combobox"]')
        ? fields.schoolOption(school)
        : fields.school(school),
      ...oracleMonthBindings(region, "startDate", entry.startDate),
      ...oracleMonthBindings(region, "endDate", attendanceEnd),
      historyBinding(
        region,
        "country",
        'input[name="countryCode"]',
        location.country && answers.countrySpec(location.country),
      ),
      geo.city(find('input[name="city"]')),
      ...(graduated === true
        ? [
            {
              name: "graduated",
              find: () =>
                region.querySelector('input[id^="af-checkbox-graduatedFlag-"]'),
              checked: true,
            },
          ]
        : []),
      historyBinding(
        region,
        "year-acquired",
        'input[name="yearAcquired"]',
        graduated === true ? dateValue?.slice(0, 4) : undefined,
      ),
      // A planned end date does not assert that the degree has been completed.
      ...oracleMonthBindings(region, dateName, dateValue),
    ]);
  }
  if (label === "Experience")
    return bind(
      [
        fields.company(find('input[name="employerName"]'), {
          name: "employer",
        }),
        fields.title(find('input[name="jobTitle"]')),
        // Some templates ask for achievements only. Reuse the résumé's
        // work bullets once, without duplicating them across both boxes.
        fields.description(
          () =>
            region.querySelector('textarea[name="responsibilities"]') ||
            region.querySelector('textarea[name="achievements"]'),
        ),
        historyBinding(
          region,
          "country",
          'input[name="countryCode"]',
          location.country && answers.countrySpec(location.country),
        ),
        geo.city(find('input[name="employerCity"]')),
        ...oracleMonthBindings(region, "startDate", entry.startDate),
        entry.currentlyWorkHere === true
          ? {
              name: "current",
              find: () =>
                region.querySelector(
                  'input[id^="af-checkbox-currentJobFlag-"]',
                ),
              checked: true,
            }
          : null,
        ...(entry.currentlyWorkHere === true
          ? []
          : oracleMonthBindings(region, "endDate", entry.endDate)),
      ].filter(Boolean),
    );
  return bind([
    historyBinding(
      region,
      "language",
      'input[name="contentItemId"]',
      entry.language,
    ),
    ...["Reading", "Writing", "Speaking"].map((skill) =>
      fields.languageLevel(question(skill), { name: skill.toLowerCase() }),
    ),
    {
      name: "native",
      find: question("Native"),
      answer:
        typeof entry.native === "boolean"
          ? answers.literalSpec("known-answer", entry.native ? "Yes" : "No")
          : null,
    },
  ]);
}

const tile = ".apply-flow-profile-item-tile";
const addSelector = "button" + tile + "__new-tile";
const editSelector = tile + "__edit-item-icon";
const timelineButtons = {
  Experience: "#timeline-add-experience-button",
  Education: "#timeline-add-education-button",
};
function timelineSections(region) {
  const sections = Object.keys(timelineButtons).filter(
    (key) =>
      region.querySelector(timelineButtons[key])?.closest('[role="region"]') ===
      region,
  );
  if (sections.length) return sections;
  // The editor can replace the whole ruler and both buttons. Only its
  // nearest history region owns it, never the enclosing application form.
  return region
    .querySelector("timeline-form-inline .standard-apply-flow-timeline-form")
    ?.closest('[role="region"]') === region
    ? Object.keys(timelineButtons)
    : [];
}
function saveButton(region) {
  const save = region.querySelector(".save-btn");
  if (save) return save;
  return [...region.querySelectorAll("timeline-form-inline button")].find(
    (button) =>
      /^(save|add (experience|education))$/i.test(button.textContent.trim()),
  );
}
// Some pages mount the editor footer before its fields. Wait for the
// actual editor instead of treating the appearance of Save as readiness.
const editorControls = {
  Education:
    "input[name=major]," +
    schoolSelector +
    ",input[name=contentItemId],[role=radiogroup][aria-label=Degree]",
  Experience: "input[name=employerName],input[name=jobTitle]",
  Skills: "input[name=skills]",
  Languages: "input[name=contentItemId]",
};
const sectionNames = {
  Education: ["education", "education history"],
  Experience: ["experience", "work experience", "employment history"],
  Languages: ["languages", "language"],
  Skills: ["skills", "skill", "more skills"],
};
function historySection(region) {
  if (!region) return undefined;
  const timeline = timelineSections(region);
  if (timeline.length)
    return (
      timeline.find((key) => region.querySelector(editorControls[key])) ||
      timeline[0]
    );
  // CX appends "Required" to the region name even when the inline editor
  // replaces the Add tile that normally identifies the section.
  const label = region
    .getAttribute("aria-label")
    ?.trim()
    .toLowerCase()
    .replace(/\s+required$/, "");
  const add = [...region.querySelectorAll(addSelector)].find(
    (button) => button.closest('[role="region"]') === region,
  );
  const name = add?.textContent
    .trim()
    .toLowerCase()
    .replace(/^add\s+/, "");
  return Object.keys(sectionNames).find(
    (key) =>
      sectionNames[key].includes(name) ||
      sectionNames[key].includes(label) ||
      (key === "Skills" && region.querySelector(".skills-desired")),
  );
}
export function oracleHistoryOwner(node) {
  for (
    let region = node.closest('[role="region"]');
    region;
    region = region.parentElement?.closest('[role="region"]')
  ) {
    if (historySection(region)) return region;
  }
  return null;
}

// The disabled list still contains the other records. Oracle inserts an
// active tile for both Add and Edit. Its summary is stale until Save returns.
function inventory(region, section) {
  const save = saveButton(region);
  if (!save && region.querySelector(".profile-item-list--disabled"))
    return null;
  const cards = [];
  const own = (node) => node.closest('[role="region"]') === region;
  const timeline = timelineSections(region).length;
  if (timeline) {
    const side = section === "Experience" ? "left" : "right";
    const column = region.querySelector(".beautiful-timeline__column--" + side);
    if (!column) return null;
    // A ruler year, a hidden date and an employer are distinct. Refuse
    // unknown cards instead of inferring a company from arbitrary text.
    for (const node of column.children) {
      if (!node.textContent.trim() && !node.querySelector("button")) continue;
      if (node.matches(tile) || node.querySelector(tile)) continue;
      const item = node.matches(".beautiful-timeline-item")
        ? node
        : node.querySelector(":scope > .beautiful-timeline-item");
      const info = item?.querySelector(".beautiful-timeline-item__info");
      if (!info) return null;
      const read = (selector) =>
        info.querySelector(selector)?.textContent.trim() || "";
      const parsed = oracleTimelineCard(
        section,
        read(".beautiful-timeline-item__title"),
        read(".beautiful-timeline-item__subtitle"),
        read(".oj-helper-hidden-accessible"),
        !!node.querySelector('[aria-invalid="true"]') ||
          /fields to fix/i.test(node.textContent),
      );
      if (!parsed) return null;
      cards.push({ ...parsed, node: item });
    }
  }
  const nodes = [...region.querySelectorAll(tile)].filter(
    (node) =>
      own(node) &&
      (!timeline ||
        node.closest(
          ".beautiful-timeline__column--" +
            (section === "Experience" ? "left" : "right"),
        )),
  );
  if (
    [...region.querySelectorAll(editSelector)].some(
      (b) => own(b) && !b.closest(tile),
    )
  )
    return null;
  for (const node of nodes) {
    if (node.matches(tile + "--active")) {
      if (!save) return null;
      continue;
    }
    const summary = node.querySelector(tile + "__summary");
    if (!summary) return null;
    const read = (suffix) =>
      summary.querySelector(tile + "__summary-" + suffix)?.textContent.trim() ||
      "";
    const invalid =
      node.matches(tile + "--invalid") ||
      !!node.querySelector(tile + "__summary-validation");
    cards.push({
      ...oracleCard(section, read("title"), read("subtitle"), invalid),
      node,
    });
  }
  return { cards, save };
}

// CX unmounts both columns while editing and can briefly show an empty
// ruler on return. Carry the two lists only across our own editor.
function timelineSnapshot(region) {
  const work = inventory(region, "Experience");
  const school = inventory(region, "Education");
  if (
    !work ||
    !school ||
    work.save ||
    school.save ||
    region.querySelector('[aria-busy="true"]')
  )
    return null;
  return { Experience: work.cards, Education: school.cards };
}
function cardKey({ title, subtitle, start, end, invalid }) {
  return JSON.stringify([title, subtitle, start, end, invalid]);
}
function retainedTimeline(before, after, edited) {
  return Object.keys(before).every((side) => {
    const remaining = after[side].map(cardKey);
    for (const card of before[side]) {
      if (card.node === edited?.node) continue;
      const index = remaining.indexOf(cardKey(card));
      if (index < 0) return false;
      remaining.splice(index, 1);
    }
    return true;
  });
}
async function settledTimeline(region, current) {
  let last, changedAt;
  return JobsDOMWait.until(
    () => {
      if (!current()) return true;
      const snapshot = timelineSnapshot(region);
      if (!snapshot) {
        if (
          !saveButton(region) &&
          !region.querySelector('[aria-busy="true"]') &&
          region.querySelector(".beautiful-timeline__column--left") &&
          region.querySelector(".beautiful-timeline__column--right")
        ) {
          // An unknown card is not a blank ruler. Allow its accessible
          // dates to mount, then let inventory report the unreadable list.
          if (last !== "unknown") {
            last = "unknown";
            changedAt = Date.now();
          }
          return Date.now() - changedAt >= 800;
        }
        last = null;
        return false;
      }
      const key = JSON.stringify(
        Object.values(snapshot).map((cards) => cards.map(cardKey)),
      );
      if (key !== last) {
        last = key;
        changedAt = Date.now();
      }
      const empty = !snapshot.Experience.length && !snapshot.Education.length;
      return Date.now() - changedAt >= (empty ? 800 : 180) && snapshot;
    },
    {
      root: region,
      interval: 100,
      timeout: region.ownerDocument.hidden ? 65000 : 5000,
    },
  );
}

function editorValues(region, section) {
  const value = (node) =>
    (JobsOracleControls?.isControl(node)
      ? JobsOracleControls.value(node)
      : node?.value
    )?.trim() || "";
  const input = (name) =>
    value(region.querySelector('input[name="' + name + '"]'));
  const date = (name) => {
    const part = (prefix) =>
      value(
        region.querySelector(
          'input[name="' + name + '"][id^="' + prefix + '-"]',
        ),
      );
    const year = part("year"),
      month = part("month");
    if (!year || !month) return "";
    const index =
      months.findIndex((m) => m.toLowerCase() === month.toLowerCase()) + 1;
    return year + "-" + String(index || month).padStart(2, "0");
  };
  if (section === "Education")
    return {
      title: input("major"),
      subtitle: value(region.querySelector(schoolSelector)),
      start: date("startDate"),
      end: date("endDate"),
      projectedCompletionDate: date("projectedCompletionDate"),
      dateAcquired: date("dateAcquired"),
      graduated: region.querySelector('input[id^="af-checkbox-graduatedFlag-"]')
        ?.checked,
      degree:
        input("contentItemId") ||
        region
          .querySelector(
            '[role="radiogroup"][aria-label="Degree"] [aria-checked="true"]',
          )
          ?.textContent.trim(),
    };
  if (section === "Experience")
    return {
      title: input("jobTitle"),
      subtitle: input("employerName"),
      start: date("startDate"),
      end: region.querySelector(
        'input[id^="af-checkbox-currentJobFlag-"]:checked',
      )
        ? "current"
        : date("endDate"),
    };
  return { title: input(section === "Skills" ? "skills" : "contentItemId") };
}
function emptyEditor(region) {
  return ![
    ...region.querySelectorAll(
      "input:not([type=hidden]),textarea,select,[role=radio][aria-checked=true]",
    ),
  ].some((node) =>
    node.matches("[type=checkbox],[type=radio]")
      ? node.checked
      : node.getAttribute("aria-checked") === "true" ||
        (!!node.value?.trim() && !JobsOracleControls.isDefault(node)),
  );
}

function editorRetained(region, section, entry, entries) {
  const values = editorValues(region, section);
  if (oracleEditorMatch(section, values, entries) !== entry) return false;
  if (section === "Education") {
    const { dateName, dateValue, graduated, attendanceEnd } =
      educationTarget(entry);
    if (
      values.graduated !== undefined &&
      values.graduated !== (graduated === true)
    )
      return false;
    for (const [name, expected, actual] of [
      ["startDate", entry.startDate, values.start],
      ["endDate", attendanceEnd, values.end],
      [dateName, dateValue, values[dateName]],
    ]) {
      const parts = oracleMonthBindings(region, name, expected);
      if (
        parts.length &&
        parts.every((part) => part.find()) &&
        actual !== expected.slice(0, 7)
      )
        return false;
    }
    if (
      entry.school &&
      region.querySelector("[name=educationalEstablishment]") &&
      !values.subtitle
    )
      return false;
    const major = region.querySelector("input[name=major]");
    if (
      entry.fieldOfStudy &&
      major &&
      !values.title &&
      !JobsOracleControls.catalogMiss(major)
    )
      return false;
    if (
      entry.degree &&
      region.querySelector(
        "input[name=contentItemId], [role=radiogroup][aria-label=Degree]",
      ) &&
      !values.degree
    )
      return false;
  }
  if (section === "Experience") {
    if (entry.company && !values.subtitle) return false;
    if (
      entry.jobTitle &&
      region.querySelector("[name=jobTitle]") &&
      !values.title
    )
      return false;
    if (
      entry.startDate &&
      region.querySelector("[name=startDate]") &&
      !values.start
    )
      return false;
    if (entry.endDate && region.querySelector("[name=endDate]") && !values.end)
      return false;
  }
  return true;
}

function action(button) {
  return (
    button?.isConnected &&
    controlVisibility(button.ownerDocument).visible(button) &&
    !button.disabled &&
    button.getAttribute("aria-disabled") !== "true" &&
    JobsPageActions.click(button)
  );
}
const noteHistory = (region, section, event, reason) =>
  JobsDiagnostics?.note?.(
    "oracle_history_" + event,
    region,
    section + ":" + reason,
  );

// Keep the same owned Add editor through misses. Searchable catalogs expose
// only the first page until queried, even when they show hundreds of options.
async function selectNewSkill(region, candidates, misses, current) {
  const input = region.querySelector(editorControls.Skills);
  const owned = () =>
    current() && input && input === region.querySelector(editorControls.Skills);
  for (const entry of candidates) {
    if (misses.has(entry)) continue;
    if (!owned() || !emptyEditor(region)) return { reason: "editor_changed" };
    if (!JobsFormPipeline.beginEntry(region)) return { reason: "stopped" };
    if (await oracleFillHistoryEntry(region, "Skills", entry, owned))
      return { entry };
    const search = owned() && JobsOracleControls.dismissedSearch(input);
    if (!search || !emptyEditor(region)) return { reason: "binding_failed" };
    noteHistory(region, "Skills", "search", search.kind);
    misses.set(entry, search.kind);
    if (search.kind === "finite")
      for (const candidate of candidates) {
        if (
          !JobsOptionMatch.pick(search.menu, oracleSkillSpec(candidate.skill))
        )
          misses.set(candidate, "finite");
      }
  }
  return {};
}

async function* fillSection(
  region,
  section,
  entries,
  canProceed,
  seenTimelines,
) {
  const live = () => region.isConnected && canProceed();
  const timeline = timelineSections(region).length > 0;
  const read = () => inventory(region, section);
  const wait = (test) =>
    JobsDOMWait.until(() => !live() || test(), {
      root: region,
      timeout: region.ownerDocument.hidden ? 65000 : 5000,
    });
  const attempted = new Set(),
    misses = new Map();
  if (timeline && !saveButton(region) && !seenTimelines.has(region)) {
    if (!(await settledTimeline(region, live)) || !live())
      return "unreadable_list";
    seenTimelines.add(region);
  } else if (
    !saveButton(region) &&
    region.querySelector(".profile-item-list--disabled")
  ) {
    if (!(await wait(read)) || !live()) return "unreadable_list";
  }
  // At most one mutation per profile record. Every iteration starts from
  // the site's current cards, including imports that arrived during a save.
  while (live()) {
    const snapshot = read();
    if (!snapshot) return "unreadable_list";
    const { cards, save } = snapshot;
    const baseline = timeline && !save ? timelineSnapshot(region) : null;
    if (timeline && !save && !baseline) return "unreadable_list";
    const available = entries.filter((entry) => !misses.has(entry));
    // An empty Add Skill editor can already be open after validation.
    // A draft or an active card still needs the usual identity check.
    const openSkill =
      save &&
      section === "Skills" &&
      !region.querySelector(tile + "--active") &&
      region.querySelectorAll(editorControls.Skills).length === 1 &&
      emptyEditor(region);
    const defaultSchool =
      section === "Education" &&
      save &&
      JobsOracleControls.isDefault(region.querySelector(schoolSelector)) &&
      !region.querySelector(tile + "--active");
    const openDefault =
      defaultSchool &&
      (emptyEditor(region) ||
        (entries.length === 1 &&
          oracleEditorMatch(section, editorValues(region, section), entries) ===
            entries[0]));
    let plan = planOracleRecords(
      section,
      available,
      cards,
      save && !openSkill && !openDefault ? editorValues(region, section) : null,
      attempted,
    );
    if (openSkill && plan.kind === "done")
      plan = { kind: "add", candidates: [], entry: null };
    if (openSkill && plan.kind !== "add") return "editor_conflict";
    if (openDefault && plan.kind !== "add") return "editor_conflict";
    if (plan.kind === "done") {
      if ([...misses.values()].includes("unchanged"))
        return "search_unconfirmed";
      if (misses.size && !available.length) return "no_matching_skills";
      return "";
    }
    if (plan.kind === "review") return plan.reason;
    const { card } = plan;
    let { entry } = plan;
    if ((plan.candidates || [entry]).some((item) => attempted.has(item)))
      return "record_not_retained";
    noteHistory(region, section, "plan", plan.kind);
    if (!save) {
      let target = card
        ? card.node.querySelector(editSelector)
        : region.querySelector(timelineButtons[section] || addSelector) ||
          region.querySelector(addSelector);
      if (card?.timeline) {
        const edit = () =>
          card.node.querySelector("button.beautiful-timeline-item__edit-icon");
        if (!edit() && (!action(card.node) || !(await wait(edit))))
          return "editor_unavailable";
        if (!live() || !region.contains(card.node)) return "editor_changed";
        target = edit();
      }
      if (!action(target)) return "editor_unavailable";
      if (
        !(await wait(
          () =>
            saveButton(region) &&
            region.querySelector(editorControls[section]) &&
            region.getAttribute("aria-busy") !== "true",
        ))
      )
        return "editor_not_open";
    }
    const button = saveButton(region);
    const activeTile = () => region.querySelector(tile + "--active");
    const active = activeTile();
    const current = () =>
      live() &&
      !!button &&
      button === saveButton(region) &&
      activeTile() === active;
    if (!current()) return "editor_changed";
    const initial = editorValues(region, section);
    const blank = emptyEditor(region);
    if (!blank && oracleEditorMatch(section, initial, entries) !== entry)
      return "editor_conflict";
    if (blank && plan.kind !== "add" && !card?.placeholder)
      return "unconfirmed_editor";
    if (
      section === "Education" &&
      region.querySelector('input[id^="af-checkbox-graduatedFlag-"]:checked') &&
      educationHistory(entry).graduated !== true
    )
      return "graduation_conflict";
    const reviewFields = [];
    if (section === "Skills" && plan.kind === "add" && blank) {
      const result = await selectNewSkill(
        region,
        plan.candidates,
        misses,
        current,
      );
      if (!current()) return "editor_changed";
      if (result.reason) return result.reason;
      if (!result.entry && (openSkill || !cards.length)) {
        const node = region.querySelector(editorControls.Skills);
        if (!node || !emptyEditor(region)) return "editor_changed";
        yield {
          button,
          reviewFields: [
            {
              node,
              reason: "档案中的技能没有匹配到网站选项，请在这里选择。",
            },
          ],
        };
        if (!current() || node !== region.querySelector(editorControls.Skills))
          return "editor_changed";
        const selected = editorValues(region, section);
        if (!selected.title) return "editor_incomplete";
        // Verify the exact catalog choice confirmed by the user. Keep this
        // local to the current list, never extend the bound Profile.
        entry = oracleEditorMatch(section, selected, entries);
        if (!entry) {
          entry = { skill: selected.title };
          entries.push(entry);
        }
        misses.delete(entry);
        if (!available.includes(entry)) available.push(entry);
      } else if (!result.entry) {
        // Only our surplus, still-blank row can be cancelled.
        if (
          !emptyEditor(region) ||
          !action(region.querySelector(".cancel-btn")) ||
          !(await wait(
            () => !saveButton(region) && read()?.cards.length === cards.length,
          ))
        )
          return "cancel_unconfirmed";
        continue;
      } else entry = result.entry;
    } else {
      if (!JobsFormPipeline.beginEntry(region)) return "stopped";
      if (
        !(await oracleFillHistoryEntry(
          region,
          section,
          entry,
          current,
          reviewFields,
        ))
      )
        return "binding_failed";
    }
    if (!current()) return "editor_changed";
    attempted.add(entry);
    const reader = JobsControlFields.create(document, () => region);
    const state = reader.state();
    if (!state.ready || reviewFields.length) {
      if (
        !reviewFields.length &&
        !state.rows.some(
          ({ public: field }) =>
            field.required &&
            field.supported &&
            JobsControlFields.blocksCompletion(field),
        )
      )
        return "editor_incomplete";
      yield { button, reviewFields };
      if (!current() || !reader.state().ready) return "editor_incomplete";
      if (
        reviewFields.some(
          ({ node }) =>
            !region.contains(node) || !reader.field(node)?.public.filled,
        )
      )
        return "editor_incomplete";
    }
    const readyToSave = () =>
      !button.matches(":disabled,[aria-disabled=true]") &&
      !region.querySelector(
        "[role=combobox][aria-expanded=true],[aria-busy=true]",
      );
    if (!readyToSave() && !(await wait(() => !current() || readyToSave())))
      return "save_unavailable";
    if (
      !current() ||
      !reader.state().ready ||
      !editorRetained(region, section, entry, entries)
    )
      return "identity_changed";
    // A disappearing list is expected only inside the very same inline
    // timeline editor opened above. A mounted list always wins, including
    // any record imported while the form was open.
    const detached =
      baseline &&
      !region.querySelector(
        ".beautiful-timeline__column--left, .beautiful-timeline__column--right",
      ) &&
      button
        .closest("timeline-form-inline")
        ?.querySelector(editorControls[section]);
    const before = detached ? snapshot : read();
    if (!before) return "unreadable_list";
    // An import can land while a picker is open. Require the record to
    // still be unclaimed, even if its imported card only shows a degree.
    const others = before.cards.filter((c) => c.node !== card?.node);
    if (!oracleStillMissing(section, available, others, entry))
      return "duplicate_before_save";
    if (!current() || !action(button)) return "save_unavailable";
    const verified = await wait(() => {
      if (saveButton(region)) return false;
      const after = read();
      if (
        !after ||
        after.cards.length < cards.length + (plan.kind === "add" ? 1 : 0)
      )
        return false;
      if (baseline) {
        const both = timelineSnapshot(region);
        if (!both || !retainedTimeline(baseline, both, card)) return false;
      }
      return (
        after.cards.filter((c) =>
          oracleSaved(
            section,
            entry,
            c,
            after.cards.length === 1 && entries.length === 1,
          ),
        ).length === 1
      );
    });
    if (!live() || !verified) return "save_unconfirmed";
    noteHistory(region, section, "saved", plan.kind);
  }
  return "stopped";
}

export async function oracleFillHistory(
  root,
  profile,
  canProceed = () => true,
  beforeRegion = null,
) {
  const sections = {
    Education: profile.educationData || [],
    Experience: profile.jobData || [],
    Languages: profile.languageData || [],
    Skills: [
      ...new Set(
        (profile.skillsData || []).filter(
          (s) => typeof s === "string" && s.trim(),
        ),
      ),
    ].map((skill) => ({ skill })),
  };
  const { visible } = controlVisibility(root.ownerDocument);
  const historyRegions = () =>
    [...root.querySelectorAll('[role="region"]')]
      .filter(visible)
      .flatMap((region) => {
        const timeline = timelineSections(region);
        const sections = timeline.length ? timeline : [historySection(region)];
        return sections.map((section) => ({ region, section }));
      })
      .filter((group) => group.section);
  let failure;
  // Each independent editor can wait for the same review. The two sides of
  // a combined timeline share one editor, so defer only that sibling.
  const visited = new Set();
  const seenTimelines = new WeakSet();
  const waiting = new Map();
  const blocked = new Set();
  function fail(region, section, reason) {
    failure ||= { section, reason };
    blocked.add(region);
    JobsFormPipeline.reportSection?.(section.toLowerCase(), "held");
    noteHistory(region, section, "pending", reason);
  }
  async function step(region, section, run) {
    try {
      const name = section.toLowerCase();
      JobsFormPipeline.reportSection?.(name, "running");
      const result = await run.next();
      if (!result.done) {
        waiting.set(region, { section, run, ...result.value });
        JobsFormPipeline.reportSection?.(name, "held");
      } else if (result.value) fail(region, section, result.value);
      else JobsFormPipeline.reportSection?.(name, "checked");
    } catch (err) {
      if (!canProceed()) throw err;
      fail(region, section, "editor_error");
    }
  }
  async function advance() {
    for (const [region, { section, run, button }] of [...waiting]) {
      if (!canProceed()) return { hold: "stopped", manualReview: true };
      waiting.delete(region);
      if (!root.contains(region) || saveButton(region) !== button)
        fail(region, section, "editor_changed");
      else await step(region, section, run);
    }
    while (true) {
      if (!canProceed()) return { hold: "stopped", manualReview: true };
      const pending = historyRegions().filter(
        (group) =>
          !visited.has(group.section) &&
          !waiting.has(group.region) &&
          !blocked.has(group.region),
      );
      if (!pending.length) break;
      const { region, section } =
        pending.find(
          ({ region, section }) =>
            saveButton(region) && historySection(region) === section,
        ) || pending[0];
      if (beforeRegion) {
        await beforeRegion(region);
        if (!canProceed()) return { hold: "stopped", manualReview: true };
        if (!root.contains(region)) continue;
      }
      visited.add(section);
      const entries = sections[section];
      if (
        timelineSections(region).length &&
        (!entries.length ||
          (saveButton(region) &&
            !region.querySelector(editorControls[section])))
      ) {
        if (saveButton(region) || !inventory(region, section)?.cards.length) {
          fail(region, section, "unconfirmed_timeline");
        }
        continue;
      }
      if (
        pending.some(
          (group) => group.section === section && group.region !== region,
        )
      )
        fail(region, section, "ambiguous_section");
      else
        await step(
          region,
          section,
          fillSection(region, section, entries, canProceed, seenTimelines),
        );
    }
    if (!failure && !waiting.size) {
      for (const { region, section } of historyRegions()) {
        if (!timelineSections(region).length) continue;
        const snapshot = inventory(region, section);
        if (
          !visited.has(section) ||
          !snapshot?.cards.length ||
          snapshot.save ||
          planOracleRecords(section, sections[section], snapshot.cards).kind !==
            "done"
        ) {
          fail(region, section, "unconfirmed_timeline");
          break;
        }
        verifyOracleTimeline(region);
      }
    }
    if (!failure && !waiting.size) return true;
    const editors = [...waiting.values()];
    return {
      hold:
        failure &&
        /duplicate|unidentified|conflict|ambiguous|unknown_card|extra_placeholder/.test(
          failure.reason,
        )
          ? "Review existing history"
          : "oracle_history_pending",
      historySection: failure?.section || editors[0]?.section,
      manualReview: true,
      reviewFields: editors.flatMap((editor) => editor.reviewFields || []),
      // Unidentified records and failed catalog choices never become
      // unscoped page questions. Other application questions still run.
      canSupplement(node, field) {
        const owner = oracleHistoryOwner(node);
        return (
          !owner ||
          (waiting.has(owner) &&
            saveButton(owner) === waiting.get(owner).button &&
            field?.required === true)
        );
      },
      continueFill: waiting.size ? advance : undefined,
    };
  }
  return advance();
}
