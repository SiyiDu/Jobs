import { JobsProfileAnswers } from "../../../src/custom/profile-answers.js";
import {
  jobsFormatFullName,
  jobsFormatStreetAddress,
} from "./profile-format.js";

// Read only the requested fact, when the adapter creates its binding. Keep find
// lazy: the previous write may replace the control. bind owns all DOM writes.
const value =
  (name, read) =>
  (find, options = {}) => ({
    name,
    find,
    answer: read(),
    ...options,
  });

export function profileFields(profile) {
  return {
    fullName: value("name", () => jobsFormatFullName(profile.nameData)),
    middleName: value("middle-name", () => profile.nameData.middleName),
    preferredName: value(
      "preferred-name",
      () => profile.nameData.preferredFirstName,
    ),
    firstName: value("first-name", () => profile.nameData.firstName),
    lastName: value("last-name", () => profile.nameData.lastName),
    email: value("email", () => profile.contactData.email),
    phone: value("phone", () => profile.contactData.phoneNumber),
    phoneCountry: value("phone-country", () =>
      JobsProfileAnswers.countrySpec(profile.addressData.country),
    ),
    phoneType: value("phone-type", () =>
      JobsProfileAnswers.phoneTypeSpec(profile.contactData.phoneDeviceType),
    ),
    linkedin: value("linkedin", () => profile.websiteData.linkedin),
    github: value("github", () => profile.websiteData.github),
    website: value("website", () => profile.websiteData.personal),
    twitter: value("twitter", () => profile.websiteData.twitter),
    source: value("source", () =>
      JobsProfileAnswers.recruitingSourceSpec(profile),
    ),
  };
}

export function addressFields(address, locales = []) {
  return {
    country: value("country", () =>
      JobsProfileAnswers.countrySpec(address.country),
    ),
    state: value("state", () =>
      JobsProfileAnswers.regionSpec(address.state, address.country),
    ),
    address1: value("address1", () => address.line1),
    address2: value("address2", () => address.line2),
    county: value("county", () => address.county),
    location: value("location", () =>
      JobsProfileAnswers.locationSpec(address, locales),
    ),
    stateText: value("state-text", () => address.state),
    city: value("city", () => address.city),
    street: value(
      "address",
      () => address.line1 && jobsFormatStreetAddress(address),
    ),
    postalCode: value("postal-code", () => address.postalCode),
  };
}

// A site's binding name can differ from the disclosure topic (e.g. legal sex).
export function disclosureFields(employment) {
  return (topic, find, options = {}) => ({
    name: topic,
    find,
    answer: JobsProfileAnswers.eeoSpec(topic, employment),
    ...options,
  });
}

export function signatureField(name, find, nameData, options = {}) {
  return { name, find, answer: jobsFormatFullName(nameData), ...options };
}

// Mark the question only. The complete caption still determines the answer.
export function consentField(name, find) {
  return { name, find, topic: "consent" };
}

// Free text and a catalog choice are different answers, even for the same fact.
export function historyFields(entry) {
  // Use the same lazy locator for matching a prefilled row and writing it.
  // A platform's display name (e.g. "employer") is not a Profile key.
  const identity =
    (key, name, read) =>
    (find, options = {}) =>
      value(name, read)(find, { ...options, historyKey: key });
  return {
    url: identity("url", "website", () => entry.url),
    company: identity("company", "company", () => entry.company),
    title: identity("jobTitle", "title", () => entry.jobTitle),
    description: value("description", () => entry.description),
    location: value("location", () => entry.location),
    startDate: value("start", () => entry.startDate),
    endDate: value("end", () => entry.endDate),
    current: (find, options = {}) => ({
      name: "current",
      find,
      checked: entry.currentlyWorkHere === true ? true : undefined,
      ...options,
    }),
    school: identity("school", "school", () => entry.school),
    schoolOption: identity("school", "school", () =>
      JobsProfileAnswers.schoolSpec(entry.school),
    ),
    major: identity("fieldOfStudy", "major", () => entry.fieldOfStudy),
    majorOption: value("major", () =>
      JobsProfileAnswers.literalSpec("known-answer", entry.fieldOfStudy),
    ),
    degree: identity("degree", "degree", () => entry.degree),
    degreeOption: value("degree", () => JobsProfileAnswers.degreeSpec(entry)),
    gpa: value("gpa", () => entry.gpa),
    language: value("language", () =>
      JobsProfileAnswers.literalSpec("known-answer", entry.language),
    ),
    languageLevel: value("proficiency", () =>
      JobsProfileAnswers.languageSpec(entry.proficiency, entry),
    ),
  };
}

export function skillsField(find, skills) {
  return {
    name: "skills",
    find,
    answers: skills.map(JobsProfileAnswers.skillSpec).filter(Boolean),
  };
}
