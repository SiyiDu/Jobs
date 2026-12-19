import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage } from "./helpers/adapter-run.mjs";
import { bindAnswerEvidence } from "../src/custom/answer-proof.js";
const account = {
  accountEmail: "account@example.test",
  accountPassword: "synthetic-local-only",
};
for (const [name, question, value] of [
  ["authorized privacy", "I acknowledge the candidate privacy notice", true],
  [
    "unrelated commitment",
    "I agree to pay a non-refundable training fee",
    null,
  ],
  ["no authorization", "I consent to recruiting data processing", null],
])
  test(`account checkbox uses ordinary answer result: ${name}`, async (t) => {
    const p = await adapterPage(t, {
      site: "workday",
      url: "https://example.wd5.myworkdayjobs.com/en-US/careers/login",
      html: `<form><input data-automation-id="email"><input type="password" data-automation-id="password"><label><input type="checkbox" data-automation-id="createAccountCheckbox">${question}</label></form>`,
    });
    const sent = [];
    p.w.chrome.runtime.sendMessage = async (message) => {
      sent.push(message);
      assert.equal(message.type, "jobs:account-consents");
      assert.equal(message.fields.length, 1);
      assert.equal(message.fields[0].type, "checkbox");
      assert.equal(message.formDocument, undefined);
      assert(!JSON.stringify(message).includes(account.accountPassword));
      assert(!JSON.stringify(message).includes(account.accountEmail));
      const field = message.fields[0],
        bound = { id: "bound-profile", lastSync: "v1" };
      const answer = {
        fieldId: field.fieldId,
        kind: value === null ? "unknown" : "answer",
        value,
        source: "ai",
        binding: { profileId: bound.id, profileVersion: bound.lastSync, field },
      };
      return { data: { answers: [bindAnswerEvidence(answer, field, bound)] } };
    };
    await p.w.workdayFillAccount(account.accountEmail, account.accountPassword);
    assert.equal(sent.length, 1);
    assert(
      !JSON.stringify({ notes: p.notes, traces: p.traces }).includes(
        account.accountPassword,
      ),
    );
    assert.equal(
      p.doc.querySelector("input[type=checkbox]").checked,
      value === true,
    );
  });
test("an unanswered optional account checkbox stays unchecked without holding the account step", async (t) => {
  const p = await adapterPage(t, {
    site: "workday",
    url: "https://example.wd5.myworkdayjobs.com/login",
    html: '<form><label><input type="checkbox" data-automation-id="createAccountCheckbox">Send me updates</label></form>',
  });
  const node = p.doc.querySelector("input");
  p.w.chrome.runtime.sendMessage = async ({ fields: [field] }) => ({
    data: { answers: [{ fieldId: field.fieldId, kind: "unknown" }] },
  });
  const fill = () => p.w.workdayFillAccount("", "");
  assert.equal((await fill()).review, undefined);
  assert.equal(node.checked, false);
  node.required = true;
  assert.equal(typeof (await fill()).review, "function");
  node.required = false;
  node.setAttribute("aria-invalid", "true");
  assert.equal(typeof (await fill()).review, "function");
  assert.equal(node.checked, false);
  node.removeAttribute("aria-invalid");
  p.w.chrome.runtime.sendMessage = async () => ({
    error: "Profile changed",
    answerFailure: "context_changed",
  });
  await assert.rejects(fill(), { answerFailure: "context_changed" });
  assert.equal(node.checked, false);
});
for (const changed of ["paused", "person-edited", "question-changed"])
  test(`account consent does not apply stale answer after ${changed}`, async (t) => {
    const p = await adapterPage(t, {
      site: "workday",
      url: "https://example.wd5.myworkdayjobs.com/login",
      html: '<form><label><input type="checkbox" data-automation-id="createAccountCheckbox">I consent to ordinary recruiting</label></form>',
    });
    let live = true;
    const node = p.doc.querySelector("input");
    const listeners = [];
    const add = node.addEventListener.bind(node);
    node.addEventListener = (type, fn, ...rest) => {
      if (type === "input") listeners.push(fn);
      return add(type, fn, ...rest);
    };
    p.w.chrome.runtime.sendMessage = async ({ fields: [field] }) => {
      if (changed === "paused") live = false;
      if (changed === "person-edited")
        for (const fn of listeners) fn({ isTrusted: true });
      if (changed === "question-changed")
        node.parentNode.lastChild.textContent =
          "I agree to a separate financial commitment";
      const bound = { id: "p", lastSync: "v" };
      return {
        data: {
          answers: [
            bindAnswerEvidence(
              {
                fieldId: field.fieldId,
                kind: "answer",
                value: true,
                binding: { profileId: "p", profileVersion: "v", field },
              },
              field,
              bound,
            ),
          ],
        },
      };
    };
    await p.w.workdayFillAccount("", "", () => live);
    assert.equal(node.checked, false);
  });
