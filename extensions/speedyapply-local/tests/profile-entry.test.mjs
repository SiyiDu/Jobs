import test from "node:test";
import assert from "node:assert/strict";
import { profileEntry } from "../src/custom/profile-entry.js";

const profile = {
  nameData: { firstName: "Example", middleName: "Q", lastName: "Applicant" },
  contactData: { email: " applicant@example.test ", phoneNumber: "5550100" },
  addressData: {
    line1: "1 Main St",
    city: "Boston",
    state: "Massachusetts",
    postalCode: "02110",
    country: "United States",
  },
  educationData: [{ school: "Example University", gpa: 3.8 }],
  employmentData: { veteran: false },
};

test("an entry the answer service names is read from the page's own Profile by its path", () => {
  assert.equal(
    profileEntry(profile, "contactData.email"),
    "applicant@example.test",
  );
  assert.equal(profileEntry(profile, "contactData.phoneNumber"), "5550100");
  assert.equal(
    profileEntry(profile, "educationData.0.school"),
    "Example University",
  );
  assert.equal(profileEntry(profile, "educationData.0.gpa"), "3.8");
  assert.equal(
    profileEntry(profile, "nameData.fullName"),
    "Example Q Applicant",
  );
  assert.equal(
    profileEntry(profile, "addressData.cityState"),
    "Boston, Massachusetts",
  );
  assert.equal(
    profileEntry(profile, "addressData.cityStatePostal"),
    "Boston, Massachusetts 02110",
  );
  assert.equal(
    profileEntry(profile, "addressData.fullAddress"),
    "1 Main St, Boston, Massachusetts, 02110, United States",
  );
});

test("a path that names nothing, a judgment or anything but an entry yields no value", () => {
  for (const path of [
    "contactData.phoneCountryCode",
    "educationData.1.school",
    "employmentData.veteran",
    "contactData",
    "__proto__.constructor",
    "contactData.email; drop",
    "",
    null,
  ])
    assert.equal(profileEntry(profile, path), null, String(path));
});
