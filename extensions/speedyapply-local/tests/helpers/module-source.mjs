import fs from "node:fs/promises";
import { transform } from "esbuild";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "@babel/parser";
import traverseModule from "@babel/traverse";
const traverse = traverseModule.default ?? traverseModule;
export function functionBlock(source, name) {
  const namespaces = new Set();
  let found;
  traverse(parse(source, { sourceType: "unambiguous" }), {
    FunctionDeclaration(path) {
      if (path.node.id?.name === name) {
        if (found) throw new Error("Duplicate function " + name);
        found = path.node;
      }
    },
    VariableDeclarator(p) {
      if (
        p.node.id.type === "Identifier" &&
        p.node.init?.type === "CallExpression" &&
        p.node.init.callee.name === "require"
      )
        namespaces.add(p.node.id.name);
    },
  });
  if (!found) throw new Error("Missing function " + name);
  return (
    [...namespaces].map((name) => "var " + name + "=globalThis;").join("\n") +
    "\n" +
    source.slice(found.start, found.end)
  );
}
// Preserve global initialization order for fixtures that supply some dependencies themselves.
const fixtureImports = [
  [
    "rippling-fields avature-site oracle-site pinpoint-site option-catalog",
    null,
  ],
  ["greenhouse-hosted-form", null],
  ["field-context", "createFieldContext"],
  ["field-values field-row fill-review fill-navigation fill-pass", null],
  ["upload-completion application-documents pdf-upload", null],
  ["icims-progress", null],
  ["retained-form-errors", "trackRetainedErrors"],
  [
    "application-sender application-steps draft-sources completion-issues icims-entry phenom-entry successfactors-entry ultipro-account panel-availability",
    null,
  ],
  [
    "workday-date platform-navigation field-commit unrecognized-fields form-readiness profile-facts review-model review-actions fill-rules fill-supplement page-commands status-messages answer-text profile-degree profile-disclosure resume-employment fill-observer management-documents stable-json client-headers step-control control-writes control-visibility education-history history-rows availability-context posting-evidence account-observation sign-in-scope sign-in-credit embedded-posting human-verification email-verification receipt-sites receipt-evidence receipt-observation receipt-context receipt-context-background history-date calendar-date application-receipts continuation autofill-settings stable-value answer-policy answer-vocabulary answer-proof run-state run-stop status-catalog automatic-flow field-description field-input-type file-field choice-activation form-context profile-extra profile-question-types question-type-vocabulary profile-contract signature-answer migration-maintenance migration-context-fields storage-migration-policy diagnostic-evidence corpus-observations corpus-case field-outcome field-outcome-vocabulary tab-submissions application-storage",
    null,
  ],
  ["review-recovery", null],
  ["graduation-window", null],
  ["start-interval", null],
  ["recovery-pause", "checkRecoveryPause"],
  ["corpus-content", "bindCorpusPage"],
  ["field-ledger", "createLedger"],
  ["control-observations", "observeControls"],
  ["page-lifetime", "pageLifetime"],
  ["page-state", "pageSessionState"],
  ["sync-state", "syncState"],
  ["private-session", "JobsPrivateSession"],
  ["brand", null],
].map(([names, guard]) => [new Set(names.split(" ")), guard]);

// Cache only a source string's compilation. Every read still resolves the current
// file and its dependencies, including fixtures that edit a dependency in place.
const compilations = new Map();
function compile(source) {
  if (!compilations.has(source)) {
    const imports = parse(source, { sourceType: "module" })
      .program.body.filter((node) => node.type === "ImportDeclaration")
      .map((node) => node.source.value);
    compilations.set(
      source,
      transform(source, { format: "cjs", target: "es2023" }).then(
        ({ code }) => ({ code, imports }),
      ),
    );
  }
  return compilations.get(source);
}
// Isolated DOM fixtures execute standard module output. Dependencies are explicit
// test doubles or previously loaded modules, linked through their real exports.
// No function bodies or imported references are rewritten by the test harness.
export async function readModule(file, encoding) {
  const source = await fs.readFile(file, encoding);
  const fileURL =
    file instanceof URL ? file : pathToFileURL(path.resolve(file));
  if (encoding !== "utf8" || !/^import |^export /m.test(source)) return source;
  // Preserve the viewer's top-level-await completion. Link named imports to
  // the real dependencies loaded in its isolated JSDOM realm.
  if (fileURL.pathname.endsWith("/diagnostics-ui.js"))
    return (
      "(async()=>{" +
      source
        .replace(
          'import { mountDiagnosticsView } from "./diagnostics-view.jsx";',
          "const { mountDiagnosticsView } = globalThis;",
        )
        .replace(
          'import { historyEventMetrics } from "./history-event-metrics.js";',
          "const { historyEventMetrics } = globalThis;",
        ) +
      "})()"
    );
  const { code, imports } = await compile(source);
  const pure = [];
  const include = async (url, guard = null) => {
    let dependency = await readModule(url, "utf8");
    if (guard === "observeControls")
      dependency +=
        "\nglobalThis.observeControls({note: (...args) => globalThis.JobsDiagnostics?.note?.(...args), trace: (...args) => globalThis.JobsDiagnostics?.trace?.(...args)});";
    pure.push(guard ? `if (!globalThis.${guard}) {${dependency}}` : dependency);
  };
  if (fileURL.pathname.endsWith("/sync.js"))
    await include(new URL("./sync-requests.js", fileURL), "JobsRequests");
  for (const [names, guard] of fixtureImports)
    for (const spec of imports)
      if (names.has(path.posix.basename(spec, ".js")) && spec.endsWith(".js"))
        await include(new URL(spec, fileURL), guard);
  for (const spec of imports.filter((spec) =>
    spec.endsWith("/public-job-url.js"),
  )) {
    const base = new URL(spec, fileURL);
    for (const [name, guard] of [
      ["job-match-rules.js", "JobsMatchRules"],
      ["job-match.js", "JobsJobMatch"],
      ["public-job-url.js", "publicJobUrl"],
    ])
      await include(new URL(name, base), guard);
  }
  return (
    pure.join("\n") +
    "\n(()=>{const module={exports:{}};const exports=module.exports;" +
    "const require=()=>new Proxy({}, {get:(_target,key)=>globalThis[key]});\n" +
    code +
    "\nfor(const [name,value] of Object.entries(module.exports)) if(name.startsWith('initialize')&&typeof value==='function') value(globalThis);" +
    "\nObject.assign(globalThis,module.exports);})();"
  );
}

export function readTestModule(file) {
  return readModule(new URL("../../" + file, import.meta.url), "utf8");
}
