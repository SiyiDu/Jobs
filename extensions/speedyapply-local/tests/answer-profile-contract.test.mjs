import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { JobsProfileContract } from "../src/custom/profile-contract.js";
const schema = JSON.parse(
  await fs.readFile(
    new URL(
      "../../../services/jobs-radar/jobs_radar/profile.schema.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
test("each schema Profile root and projected child declares an explicit AI privacy policy", () => {
  const policies = schema["x-answerProjection"];
  assert.deepEqual(
    Object.keys(policies).sort(),
    Object.keys(schema.properties).sort(),
  );
  for (const [name, policy] of Object.entries(policies)) {
    assert(["include", "project", "exclude"].includes(policy.mode));
    if (policy.mode === "project")
      assert.deepEqual(
        [...policy.include, ...policy.exclude].sort(),
        Object.keys(schema.properties[name].properties).sort(),
      );
    if (policy.mode === "exclude") assert(policy.reason);
  }
});
test("schema-generated projection keeps phone type but excludes contact numbers and binaries", () => {
  const profile = {
    profileName: "Fixture",
    nameData: { firstName: "Example" },
    addressData: {
      city: "City",
      state: "State",
      country: "United States",
      line1: "PRIVATE",
    },
    contactData: {
      email: "PRIVATE",
      phoneNumber: "PRIVATE",
      phoneCountryCode: "PRIVATE",
      phoneDeviceType: "Mobile",
    },
    resumeData: { resumeBase64: "PRIVATE" },
    educationData: [{ endDate: "2027-05", graduationDate: "2027-05-17" }],
    applicationData: { sponsorshipNow: false, sponsorshipFuture: true },
  };
  const complete = Object.fromEntries(
    schema.required.map((key) => [
      key,
      schema.properties[key].type === "array" ? [] : {},
    ]),
  );
  const projected = JobsProfileContract.projectAnswerProfile({
    ...complete,
    ...profile,
  });
  assert.equal(projected.applicationData.sponsorshipNow, false);
  assert.equal(projected.educationData[0].graduationDate, "2027-05-17");
  assert.deepEqual(projected.addressData, {
    line1: "PRIVATE",
    city: "City",
    state: "State",
    country: "United States",
  });
  assert.deepEqual(projected.contactData, { phoneDeviceType: "Mobile" });
  assert.equal(projected.resumeData, undefined);
  assert.equal(projected.contactData.phoneNumber, undefined);
  assert.equal(projected.contactData.email, undefined);
});
test("the generated contract accepts sectioned notes and the unrecorded-circumstances declaration", async () => {
  const { JobsAnswerPolicy } = await import("../src/custom/answer-policy.js");
  const complete = Object.fromEntries(
    schema.required.map((key) => [
      key,
      schema.properties[key].type === "array" ? [] : {},
    ]),
  );
  const profile = (applicationData) => ({
    ...complete,
    profileName: "Fixture",
    applicationData,
  });
  const applicationData = {
    aiNotes: "Synthetic unsorted note.",
    notes: {
      circumstances: "Synthetic circumstance note.",
      preferences: "Synthetic preference note.",
    },
    defaultAnswers: ["government", "unrecorded"],
  };
  assert.equal(JobsProfileContract.version, schema["x-version"]);
  assert.deepEqual(
    JobsProfileContract.projectAnswerProfile(profile(applicationData))
      .applicationData,
    applicationData,
  );
  for (const invalid of [
    { notes: { misc: "Synthetic note." } },
    { notes: { education: 1 } },
    { notes: "Synthetic note." },
    { defaultAnswers: ["unrecorded", "everything"] },
  ])
    assert.equal(JobsProfileContract.validate(profile(invalid)).valid, false);
  // Every declaration category and note section has its fixed text in the generated policy.
  assert.deepEqual(
    Object.keys(JobsAnswerPolicy.defaultDescriptions).sort(),
    Object.keys(schema["x-defaultAnswers"]).sort(),
  );
  assert.deepEqual(
    Object.keys(JobsAnswerPolicy.noteSections),
    Object.keys(schema["x-noteSections"]),
  );
  assert.deepEqual(Object.keys(JobsAnswerPolicy.noteSections), [
    ...Object.keys(
      schema.properties.applicationData.properties.notes.properties,
    ),
    "other",
  ]);
});
