import { normalizeAnswerText as normalize } from "./answer-text.js";
import { educationHistory } from "./education-history.js";
import { graduationWindowAnswer } from "./graduation-window.js";
import { AnswerVocabulary } from "./answer-vocabulary.js";
import { historyDate } from "./history-date.js";
import { highestEducation, degreeTiers } from "./profile-degree.js";
import { optionalBlank } from "./completion-issues.js";
export function profileFacts({
  currentEmployment,
  today,
  present,
  dateAnswer,
  months,
  degreeAliases,
  country,
  usStates,
  locationSpec,
  postalPlaceSpec,
  educationReaders,
  dateParts,
}) {
  return {
    job(state) {
      let { rule, question, profile, context, missing, answered } = state;

      let rows = profile?.jobData || [];
      if (rule.kind === "internship")
        return rows.some(
          (row) =>
            /\bintern(?:ship)?\b/i.test(row.jobTitle || "") &&
            ((/^\d{4}-\d{2}$/.test(row.endDate || "") &&
              row.endDate <
                (context.now || new Date().toISOString().slice(0, 7))) ||
              (/currently working/.test(normalize(question)) &&
                row.currentlyWorkHere === true)),
        )
          ? answered("Yes")
          : missing("history_not_confirmed_complete");
      if (rule.currentOnly) {
        const employment = currentEmployment(
          rows,
          rule.jobField,
          context.now || today(),
        );
        if (rule.kind === "employment-boolean") {
          if (employment.state === "unknown")
            return missing("current_employment_unknown");
          return answered(employment.state === "current" ? "Yes" : "No");
        }
        if (employment.state === "current") return answered(employment.value);
        if (optionalBlank(context))
          return answered("", [], {
            profileOnly: true,
            reason: "optional_skipped",
          });
        if (employment.state === "unknown")
          return missing("current_employment_unknown");
        const { employment_status, applicability } =
          AnswerVocabulary.optionConcepts;
        const [answer] = applicability.not_applicable;
        const tiers = [
          employment_status.not_employed,
          applicability.not_applicable,
        ];
        return answered(answer, tiers.flat(), {
          reason: "no_current_employment",
          optionSpec: {
            topic: rule.topic,
            answer,
            query: answer,
            tiers,
            equivalentMatches: true,
          },
        });
      }
      if (rows.length > 1) {
        const dated = rows.map((row) => ({
          row,
          date: row.currentlyWorkHere ? "9999-12" : row.endDate,
        }));
        if (
          dated.some(
            (item) => !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(item.date || ""),
          )
        )
          return missing("ambiguous_employment_order");
        const latest = dated
          .map((item) => item.date)
          .sort()
          .at(-1);
        rows = dated
          .filter((item) => item.date === latest)
          .map((item) => item.row);
      }
      const value = rows.length === 1 ? rows[0][rule.jobField] : null;
      return present(value)
        ? answered(value)
        : missing("missing_or_ambiguous_employment");
    },
    personal(state) {
      let { rule, question, profile, context, missing, answered } = state;

      const [group, key] = rule.field.split(".");
      let value =
        key === "fullName"
          ? [
              profile?.nameData?.firstName,
              profile?.nameData?.middleName,
              profile?.nameData?.lastName,
            ]
              .filter(Boolean)
              .join(" ")
          : profile?.[group]?.[key];
      if (key.startsWith("preferred")) {
        if (!profile?.nameData?.preferredName) {
          if (
            profile?.nameData?.preferredName !== false ||
            context.required !== true
          )
            return missing("preferred_name_unspecified");
          const name = profile.nameData;
          value =
            key === "preferredFullName"
              ? [name.firstName, name.middleName, name.lastName]
                  .filter(Boolean)
                  .join(" ")
              : name[
                  key.replace(/^preferred(.)/, (_match, letter) =>
                    letter.toLowerCase(),
                  )
                ];
          return present(value)
            ? answered(value)
            : missing("preferred_name_unspecified");
        }
        if (key === "preferredFullName")
          value = [
            profile.nameData.preferredFirstName,
            profile.nameData.preferredMiddleName,
            profile.nameData.preferredLastName,
          ]
            .filter(Boolean)
            .join(" ");
      }
      if (key === "fullAddress")
        value =
          present(profile?.addressData?.line1) &&
          present(profile?.addressData?.city)
            ? [
                profile?.addressData?.line1,
                profile?.addressData?.line2,
                profile?.addressData?.city,
                profile?.addressData?.state,
                profile?.addressData?.postalCode,
                profile?.addressData?.country,
              ]
                .filter(Boolean)
                .join(", ")
            : null;
      if (key === "location")
        value = present(profile?.addressData?.city)
          ? [
              profile?.addressData?.city,
              profile?.addressData?.state,
              ...(rule.includePostalCode
                ? [profile?.addressData?.postalCode]
                : []),
              ...(/country/.test(normalize(question))
                ? [profile?.addressData?.country]
                : []),
            ]
              .filter(Boolean)
              .join(", ")
          : null;
      if (rule.field === "websiteData.personal" && !present(value)) {
        const websites = profile?.websiteData?.websites;
        if (Array.isArray(websites) && websites.length === 1)
          value = websites[0];
        // A direct generic Website prompt can use a known public profile.
        // An ambiguous custom list or a company-website prompt is not inferred.
        if (
          !present(value) &&
          (!websites || websites.length === 0) &&
          /^website(?: url)?[?:.*\s]*$/i.test(question)
        )
          value =
            profile?.websiteData?.github || profile?.websiteData?.linkedin;
      }
      if (
        rule.includePartialEducation &&
        /^(?:high school(?: diploma)?|ged)$/i.test(
          String(value ?? "").trim(),
        ) &&
        context.options?.some((label) => normalize(label) === "some college") &&
        profile?.educationData?.some(
          (row) =>
            educationHistory(row, context.now).attending === true &&
            degreeTiers(row.degree)
              .flat()
              .some((label) => /^(?:associate|bachelor)\b/i.test(label)),
        )
      )
        value = "Some College";
      if (
        rule.profileOnly &&
        profile?.[group] &&
        (value == null || (typeof value === "string" && !value.trim()))
      )
        return {
          ...rule,
          answer: "",
          aliases: [],
          reason: "empty_optional_profile_field",
        };
      if (typeof value !== "string" || !value.trim())
        return {
          ...rule,
          answer: null,
          aliases: [],
          reason: "missing_profile_field",
        };
      if (rule.topic === "start_date") {
        let answer = dateAnswer(value, question, context);
        if (
          answer &&
          /month and year/i.test(question) &&
          !["date", "month"].includes(context.inputType || context.type)
        ) {
          const [year, month] = value.split("-");
          answer = months[Number(month) - 1] + " " + year;
        }
        if (!answer) return missing("invalid_date");
        const [year, month, day] = value.split("-");
        return answered(
          answer,
          [
            answer,
            value,
            `${months[Number(month) - 1]} ${Number(day)}, ${year}`,
            `${months[Number(month) - 1].slice(0, 3)} ${Number(day)}, ${year}`,
          ],
          {
            isoDate: value,
            referenceDate: context.now || today(),
          },
        );
      }
      const aliases =
        rule.kind === "degree" ? degreeAliases(value.trim()) : [value.trim()];
      if (rule.field === "addressData.country" && country(value) === "US")
        aliases.push("United States", "United States of America", "USA", "US");
      if (
        rule.field === "addressData.state" &&
        country(profile?.addressData?.country) === "US"
      ) {
        const state = Object.entries(usStates).find(
          ([code, name]) =>
            normalize(value) === normalize(code) ||
            normalize(value) === normalize(name),
        );
        if (state) aliases.push(...state);
      }
      // A place list picks the applicant's city in its state and country; a
      // postal-code search picks the code's result in the applicant's city.
      const place =
        key === "location" && !rule.includePostalCode
          ? locationSpec(profile?.addressData)
          : key === "postalCode"
            ? postalPlaceSpec(profile?.addressData)
            : null;
      return {
        ...rule,
        answer: aliases[0],
        aliases,
        reason: "profile",
        ...(place ? { optionSpec: place } : {}),
      };
    },
    education(state) {
      let { rule, question, profile, context, missing, answered } = state;
      const allEducations = profile?.educationData || [];
      const scopedEducations = Number.isInteger(context.educationIndex)
        ? allEducations.slice(
            context.educationIndex,
            context.educationIndex + 1,
          )
        : allEducations;
      let educations =
        rule.currentEducationOnly ||
        (rule.currentSchool && scopedEducations.length > 1)
          ? scopedEducations.filter((row) => row.currentlyAttending === true)
          : scopedEducations;
      if (rule.currentSchool && educations[0]?.currentlyAttending === false)
        return missing();
      if (rule.includingCurrent) {
        const highest = highestEducation(educations);
        if (!highest) return missing("missing_or_ambiguous_education");
        educations = [highest];
      }
      // Scope exactly once. The shared readers take the selected records
      // directly, without classifying a synthetic label or indexing twice.
      const scoped = {
        ...state,
        profile: { ...profile, educationData: educations },
        context: { ...context, educationIndex: undefined },
      };
      if (rule.kind === "graduation-window") {
        if (
          ![
            "yesno",
            "radio",
            "custom-radio",
            "select-one",
            "combobox",
          ].includes(context.inputType)
        )
          return null;
        if (
          rule.firstDegree &&
          (educations.length !== 1 ||
            !degreeTiers(educations[0].degree)
              .flat()
              .some((label) => /^bachelor/i.test(label)))
        )
          return missing();
        const value = graduationWindowAnswer(
          rule.windows,
          educations,
          context.now || today(),
        );
        return value === undefined
          ? missing("missing_or_ambiguous_education")
          : answered(value ? "Yes" : "No");
      }
      if (rule.kind === "gpa-scale") {
        const ratio =
          educations.length === 1
            ? String(educations[0].gpa || "").match(
                /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/,
              )
            : null;
        return ratio
          ? answered(
              ratio[2],
              [
                ratio[2],
                String(Number(ratio[2])),
                `${Number(ratio[2]).toFixed(1)}`,
              ],
              { scale: Number(ratio[2]) },
            )
          : missing("missing_gpa_scale");
      }
      if (rule.kind === "graduated")
        return educationReaders.graduated.answer(scoped);
      if (rule.educationField) {
        if (rule.kind === "education-boolean") {
          const fact = educationHistory(
            educations.length === 1 ? educations[0] : undefined,
            context.now,
          );
          if (fact.conflict) return missing("education_status_conflict");
          const value = fact.attending;
          if (value === undefined)
            return missing("missing_or_ambiguous_education");
          if (value && context.throughInternship) {
            const { earliestStartDate, availableUntil } =
              profile.applicationData || {};
            // A month alone cannot establish attendance through that same month.
            if (
              !dateParts(earliestStartDate) ||
              !dateParts(availableUntil) ||
              earliestStartDate > availableUntil ||
              earliestStartDate < (context.now || today()) ||
              (!dateParts(fact.end) &&
                !/^\d{4}-(0[1-9]|1[0-2])$/.test(fact.end || "")) ||
              fact.end < availableUntil
            )
              return missing("missing_or_ambiguous_education");
          }
          return answered(value ? "Yes" : "No");
        }
        const original = educationReaders.education.answer(scoped);
        if (rule.requiredScale && original?.scale !== rule.requiredScale)
          return missing("gpa_scale_conversion_unconfirmed");
        return original;
      }
      const wantsExact =
        rule.kind === "exact-date" ||
        (context.inputType || context.type) === "date" ||
        /\bdd\b/.test(context.placeholder || "");
      if (wantsExact) {
        const starting = rule.topic === "education_start";
        const exact = educations.map((row) =>
            historyDate(
              starting ? row.startDate : row.graduationDate || row.endDate,
            ),
          ),
          valid = exact.filter(dateParts);
        if (
          valid.length !== educations.length ||
          !valid.length ||
          new Set(valid).size !== 1
        )
          return missing("missing_day_precision");
        if (
          educations.some(
            (row) =>
              !starting &&
              row.endDate &&
              row.endDate.slice(0, 7) !== valid[0].slice(0, 7),
          )
        )
          return missing("education_date_conflict");
        const answer = dateAnswer(valid[0], question, context);
        return {
          ...answered(answer, [answer, valid[0]], { isoDate: valid[0] }),
          kind: "exact-date",
          field: starting
            ? "educationData.startDate"
            : "educationData.graduationDate",
        };
      }
      const dateField =
        rule.topic === "education_start" ? "startDate" : "endDate";
      const dates = [
        ...new Set(
          educations
            .map((row) => row[dateField])
            .filter((value) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value || "")),
        ),
      ];
      if (
        dates.length !== 1 ||
        educations.some(
          (row) => !/^\d{4}-(0[1-9]|1[0-2])$/.test(row[dateField] || ""),
        )
      )
        return {
          ...rule,
          answer: null,
          aliases: [],
          reason: "missing_or_ambiguous_education",
        };
      const original = educationReaders.graduation.answer({
        rule,
        profile: { educationData: [{ endDate: dates[0] }] },
      });
      return {
        ...original,
        ...rule,
        answer:
          (context.inputType || context.type) === "month"
            ? dates[0]
            : original.answer,
      };
    },
  };
}
