import test from "node:test";
import assert from "node:assert/strict";
import { saveAccountSettings } from "../src/custom/account-settings.js";
import { popupPage, until } from "./helpers/popup-page.mjs";

function fixture(seed = {}) {
  let data = structuredClone(seed);
  return {
    get: async (key) => {
      assert.equal(key, "autofillAccount");
      return structuredClone(data);
    },
    set: async (next) => {
      data = structuredClone(next);
    },
    value: () => data.autofillAccount,
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}
const turn = () => new Promise((done) => setTimeout(done, 0));

test("a pending clear followed by a blank-password save cannot restore the old password", async () => {
  const storage = fixture({
    autofillAccount: { accountPassword: "synthetic-old" },
  });
  const first = deferred(),
    second = deferred();
  const write = storage.set;
  let writes = 0;
  storage.set = async (value) => {
    await (++writes === 1 ? first.promise : second.promise);
    await write(value);
  };
  const clear = saveAccountSettings(storage, {
    accountEmail: "first@example.test",
    password: "",
    clearPassword: true,
  });
  await until(() => writes === 1);
  const preserve = saveAccountSettings(storage, {
    accountEmail: "second@example.test",
    password: "",
  });
  await turn();
  first.resolve();
  await clear;
  second.resolve();
  await preserve;
  assert.equal(storage.value().accountPassword, "");
  assert.equal(storage.value().accountEmail, "second@example.test");
});

function accountPopup(storage) {
  const h = popupPage(async () => ({ error: "No job selected" }), storage);
  const find = (id) => h.w.document.getElementById("jobs-account-" + id);
  return {
    ...h,
    find,
    async open() {
      if (!find("toggle")) await h.openTool("登录账号");
      await until(() => find("toggle"));
      find("toggle").click();
      await until(() => find("email"));
    },
    input(id, value) {
      Object.getOwnPropertyDescriptor(
        h.w.HTMLInputElement.prototype,
        "value",
      ).set.call(find(id), value);
      find(id).dispatchEvent(new h.w.Event("input", { bubbles: true }));
    },
    submit() {
      find("form").dispatchEvent(
        new h.w.Event("submit", { bubbles: true, cancelable: true }),
      );
    },
  };
}

test("an older save acknowledgement cannot erase a newer draft or call it saved", async () => {
  const storage = fixture();
  const gate = deferred();
  const write = storage.set;
  let writing = false;
  storage.set = async (value) => {
    writing = true;
    await gate.promise;
    await write(value);
  };
  const h = accountPopup(storage);
  try {
    await h.open();
    h.input("email", "saved@example.test");
    h.input("password", "synthetic-saved");
    await turn();
    h.submit();
    await until(() => writing);
    // A late input callback may arrive even after the disabled render.
    h.input("email", "draft@example.test");
    h.input("password", "synthetic-new-draft");
    await turn();
    gate.resolve();
    await until(() => !h.find("save").disabled);
    assert.equal(h.find("email").value, "draft@example.test");
    assert.equal(h.find("password").value, "synthetic-new-draft");
    assert.match(h.find("status").textContent, /当前修改尚未保存/);
    assert.equal(storage.value().accountEmail, "saved@example.test");
    h.submit();
    await until(() => h.find("password").value === "");
    assert.equal(storage.value().accountPassword, "synthetic-new-draft");
    assert.deepEqual(h.errors, []);
  } finally {
    gate.resolve();
    h.close();
  }
});
