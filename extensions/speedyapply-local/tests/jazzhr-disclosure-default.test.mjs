import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

const known = {
  ...profile,
  employmentData: {
    ...profile.employmentData,
    gender: "Female",
    ethnicity: "Asian",
    hispanicOrLatino: false,
  },
};
const form = (selected = "selected") => `<form>
  <label for="resumator-eeo_gender-value">Gender</label>
  <select id="resumator-eeo_gender-value">
    <option value="0" ${selected}>Decline to answer</option>
    <option value="1">Male</option><option value="2">Female</option>
  </select>
  <label for="resumator-eeo_race-value">Race</label>
  <select id="resumator-eeo_race-value">
    <option value="0" ${selected}>Decline to answer</option>
    <option value="1">White, not Hispanic or Latino</option>
    <option value="2">Asian, not Hispanic or Latino</option>
  </select></form>`;
const setup = async (
  t,
  { html = form(), host = "fixture.applytojob.com", late = false } = {},
) => {
  const p = await adapterPage(t, {
    site: "jazzhr",
    html: late ? html : "",
    url: `https://${host}/apply/fixture`,
  });
  if (!late) p.doc.body.innerHTML = html;
  return p;
};
const values = (p) =>
  [...p.doc.querySelectorAll("select")].map((n) => n.selectedOptions[0].text);
const fill = (p, current = known) =>
  p.fill((w) => w.jazzhrFillDisclosures(current.employmentData), { current });

test("a person changing back to decline before any scan retains that choice across runs and control replacement", async (t) => {
  const p = await setup(t);
  for (const node of p.doc.querySelectorAll("select")) {
    node.value = "2";
    node.dispatchEvent(new p.w.Event("change", { bubbles: true }));
    node.value = "0";
    node.dispatchEvent(new p.w.Event("change", { bubbles: true }));
  }
  await fill(p);
  assert.deepEqual(values(p), ["Decline to answer", "Decline to answer"]);
  for (const node of p.doc.querySelectorAll("select"))
    node.replaceWith(node.cloneNode(true));
  await fill(p);
  assert.deepEqual(values(p), ["Decline to answer", "Decline to answer"]);
  assert.equal(
    p.traces.some((entry) => entry.result === "committed"),
    false,
  );
});

test("late injection preserves existing refusal when prior interaction is unknown", async (t) => {
  const p = await setup(t, { late: true });
  await fill(p);
  assert.deepEqual(values(p), ["Decline to answer", "Decline to answer"]);
  assert.equal(
    p.traces.some((entry) => entry.result === "committed"),
    false,
  );
});
