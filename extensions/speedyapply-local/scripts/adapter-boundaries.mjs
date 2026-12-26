import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "@babel/parser";
import traverse from "@babel/traverse";
import {
  isPhase,
  manualEntryPhases,
  statusGroup,
} from "../src/custom/status-catalog.js";

// Check decision points, not site names, selectors or translated keywords.
// A new adapter is covered before it has any fixtures of its own.
const literal = (node) =>
  node?.type === "StringLiteral"
    ? node.value
    : node?.type === "TemplateLiteral" && !node.expressions.length
      ? node.quasis[0].value.cooked
      : undefined;
const proofWriters = ["jobsSaveApplicationRecord", "jobsCaptureMarker"];
const key = (node) => {
  const property = node.property ?? node.key;
  return literal(property) ?? (!node.computed ? property?.name : undefined);
};

export function checkAdapter(file, source) {
  const routing = file === "routing.js";
  const component = file.startsWith("src/custom/");
  const fail = (node, message) => {
    throw Error(`${file}:${node.loc.start.line} — ${message}`);
  };
  const phase = (node) => {
    if (node?.type === "ConditionalExpression") {
      phase(node.consequent);
      phase(node.alternate);
      return;
    }
    const value = literal(node);
    if (
      value !== undefined &&
      (!isPhase(value) ||
        statusGroup(value) === "submitted" ||
        [
          "job-unavailable",
          "previously-confirmed",
          "submitting",
          "submission-unconfirmed",
        ].includes(value))
    )
      fail(
        node,
        "Use JobsAvailability or shared/response-capture.js for terminal outcomes",
      );
    if (value === "complete-required" || key(node) === "message")
      fail(node, "Use reportFailure for step errors");
  };
  const ast = parse(source, { sourceType: "module" });
  // A route may read the label of the control offered to its match predicate.
  // It must not read a notice elsewhere on the page to infer a terminal state.
  const controlLabels = new WeakSet();
  traverse.cheap(ast, (node) => {
    if (
      node.type === "ImportSpecifier" &&
      proofWriters.includes(node.imported.name)
    )
      fail(node, "Register evidence through shared/response-capture.js");
    if (node.type === "ObjectProperty") {
      const name = key(node);
      if (
        routing &&
        name === "match" &&
        node.value.params?.[0]?.type === "Identifier"
      ) {
        const control = node.value.params[0].name;
        traverse.cheap(node.value.body, (part) => {
          if (
            part.object?.name === control &&
            ["textContent", "innerText"].includes(key(part))
          )
            controlLabels.add(part);
        });
      }
      // Component protocols also have their own local phases, such as draft.
      if (name === "phase" && (!component || isPhase(literal(node.value))))
        phase(node.value);
      if (
        name === "manualPhase" &&
        (!routing || !Object.hasOwn(manualEntryPhases, literal(node.value)))
      )
        fail(
          node,
          "Only manual entry actions belong here. Register posting notices in availability-rules.js",
        );
      if (["jobsSyncProof", "receiptSaved"].includes(name))
        fail(
          node,
          "Receipt proof and acknowledgement belong to shared/response-capture.js",
        );
      if (name === "action" && ["next", "submit"].includes(literal(node.value)))
        fail(node, "Use jobsFormNavigation or navigationStep");
    }
    if (
      node.type === "MemberExpression" ||
      node.type === "OptionalMemberExpression"
    ) {
      const name = key(node);
      if (name === "advance" && node.object?.name === "JobsAutomatic")
        fail(
          node,
          "Use runForm to bind the Profile to the current posting before advancing",
        );
      if (
        routing &&
        !controlLabels.has(node) &&
        ["innerText", "textContent", "innerHTML"].includes(name)
      )
        fail(
          node,
          "Routes describe controls. Put page notices in the shared observers",
        );
      if (
        (!component && name === "sendMessage") ||
        [
          ...proofWriters,
          "confirmed",
          "attempted",
          "clickNavigate",
          "beforeNavigate",
        ].includes(name)
      )
        fail(node, "Use shared application, navigation and receipt observers");
    }
    if (
      [
        "MemberExpression",
        "OptionalMemberExpression",
        "ObjectProperty",
      ].includes(node.type) &&
      [
        "autoSubmit",
        "autoClickNextPage",
        "autoStart",
        "autoCloseFinishedPages",
      ].includes(key(node))
    )
      fail(node, "Use shared navigation, application and close policies");
    if (
      node.type === "CallExpression" ||
      node.type === "OptionalCallExpression"
    ) {
      const name = node.callee.name ?? key(node.callee);
      if (component && name === "sendMessage") {
        // Components may have a platform-specific bridge to the worker.
        const type = node.arguments[0]?.properties?.find(
          (p) => key(p) === "type",
        );
        const platform = path.basename(file).split("-")[0];
        if (!literal(type?.value)?.startsWith("jobs:" + platform + "-"))
          fail(
            node,
            "Use shared observers for application and receipt messages",
          );
      }
      if (proofWriters.includes(name))
        fail(node, "Register evidence through shared/response-capture.js");
      if (["report", "setMessage"].includes(name) && node.arguments.length)
        phase(node.arguments[0]);
      if (
        (["submit", "requestSubmit"].includes(name) ||
          (name === "close" &&
            (["window", "globalThis", "self", "top"].includes(
              node.callee.object?.name,
            ) ||
              (node.callee.type === "Identifier" && !node.arguments.length))) ||
          (!component && ["click", "dispatchEvent"].includes(name))) &&
        node.callee.object?.name !== "JobsPageActions"
      )
        fail(
          node,
          "Use JobsPageActions for widget actions and the shared pipeline for navigation",
        );
    }
  });
}

export async function checkAdapterBoundaries(root) {
  const base = path.join(root, "source/content");
  const files = await fs.readdir(path.join(base, "adapters"), {
    recursive: true,
  });
  const adapters = files.filter((file) => file.endsWith(".js"));
  const platforms = new Set(adapters.map((file) => path.basename(file, ".js")));
  const platformFiles = async (dir) =>
    (await fs.readdir(dir)).filter(
      (file) => file.endsWith(".js") && platforms.has(file.split("-")[0]),
    );
  const shared = await platformFiles(path.join(base, "shared"));
  const custom = await platformFiles(path.join(root, "src/custom"));
  const paths = [
    "routing.js",
    "shared/single-page.js",
    "shared/profile-fields.js",
    "shared/account-fields.js",
    ...adapters.map((file) => "adapters/" + file),
    ...shared.map((file) => "shared/" + file),
  ];
  const check = async (dir, file) =>
    checkAdapter(file, await fs.readFile(path.join(dir, file), "utf8"));
  await Promise.all([
    ...paths.map((file) => check(base, file)),
    check(root, "src/custom/platform-structure.js"),
    ...custom.map((file) => check(root, "src/custom/" + file)),
  ]);
}
