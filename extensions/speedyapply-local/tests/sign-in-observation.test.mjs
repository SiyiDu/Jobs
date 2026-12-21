import test from "node:test";

import assert from "node:assert/strict";
import { accountPage, login, until } from "./helpers/account-flow.mjs";

test("script click, requestSubmit, native trusted submit, and unrelated default-submit buttons never teach", async (t) => {
  const p = await accountPage(t, { autoNext: false });
  await p.start();
  await until(() => p.phases.at(-1) === "unknown-account");
  p.doc
    .querySelector("form")
    .addEventListener("submit", (e) => e.preventDefault());
  p.select("click_filter").click();
  p.doc.querySelector("form").requestSubmit();
  p.fire("submit", p.doc.querySelector("form"));
  p.fire("click", p.doc.querySelector("#unrelated"));
  assert.equal((await p.read()).mode, "unknown");
  p.fire("keydown", p.select("password"), { key: "Enter" });
  assert.equal((await p.read()).mode, "default");
});

test("a form replaced during a login claim cannot activate the detached old button", async (t) => {
  const p = await accountPage(t);
  await p.backend.act("submitted", { mode: "default" });
  let clicks = 0;
  p.select("click_filter").onclick = () => clicks++;
  p.w.chrome.runtime.sendMessage = async (m) => {
    const r = await p.send(m);
    if (m.action === "claim") p.show(login);
    return r;
  };
  await p.run("sign-in");
  assert.equal(clicks, 0);
});

test("person editing during explicit overwrite stops replacement of the remaining own fields", async (t) => {
  const p = await accountPage(t);
  await p.backend.act("reset");
  p.select("email").value = "own@example.test";
  p.select("password").value = "keep-this-password";
  p.select("email").addEventListener(
    "input",
    () => {
      p.select("email").value = "person-new@example.test";
      p.fire("input", p.select("email"));
    },
    { once: true },
  );
  await p.run("sign-in");
  assert.equal(p.select("email").value, "person-new@example.test");
  assert.equal(p.select("password").value, "keep-this-password");
  assert.equal((await p.read()).flow.overridden, true);
  assert.equal((await p.read()).flow.login, false);
});
