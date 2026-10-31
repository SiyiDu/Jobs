import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { locateField } from "../src/custom/field-location.js";

test("locating highlights and focuses the checked group member without changing answers", (t) => {
  const w = new JSDOM(
    '<input type="radio" name="r"><input type="radio" name="r" checked>',
  ).window;
  t.after(() => w.close());
  const group = [...w.document.querySelectorAll("input")],
    target = group[1],
    actions = [];
  let writes = 0;
  for (const type of ["input", "change", "click", "submit"])
    w.document.addEventListener(type, () => writes++);
  target.scrollIntoView = (options) => actions.push(["scroll", options]);
  target.animate = () => actions.push(["highlight"]);
  assert.equal(locateField({ node: group[0], group }).ok, true);
  assert.equal(w.document.activeElement, target);
  assert.deepEqual(
    actions.map((a) => a[0]),
    ["scroll", "highlight"],
  );
  assert.deepEqual(
    group.map((n) => n.checked),
    [false, true],
  );
  assert.equal(writes, 0);
  target.remove();
  assert.match(locateField({ node: target }).error, /未找到/);
  assert.match(locateField(undefined).error, /未找到/);
});
