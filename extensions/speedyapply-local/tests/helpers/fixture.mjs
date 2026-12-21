import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../../", import.meta.url));
const file = (entry) =>
  entry.includes("/") ? entry : "src/custom/" + entry + ".js";

// Expose only the requested replacements to the test window. Re-export
// everything else from the actual module, preserving shared dependencies.
function fixtureDoubles(doubles) {
  const overrides = new Map(
    Object.entries(doubles).map(([entry, names]) => [
      path.resolve(root, file(entry)),
      names,
    ]),
  );
  return {
    name: "fixture-doubles",
    setup(build) {
      build.onLoad({ filter: /\.js$/ }, ({ path: filename, suffix }) => {
        const names = overrides.get(filename);
        if (!names?.length || suffix) return;
        const original = JSON.stringify(filename + "?original");
        const bindings = names.map(
          (name) => `
          export let ${name} = Object.hasOwn(globalThis, "${name}") ? globalThis.${name} : actual.${name};
          Object.defineProperty(globalThis, "${name}", {
            configurable: true, get: () => ${name}, set: next => { ${name} = next }
          });
        `,
        );
        return {
          contents: `export * from ${original};
          import * as actual from ${original};
          ${bindings.join("\n")}`,
        };
      });
    },
  };
}

// JSDOM and vm.Script cannot import extension URLs. esbuild links the real ESM
// graph once for a scenario. Only the requested entry exports are exposed to
// the fixture. Evaluating the result in another window creates fresh state.
export async function fixtureSource(
  entries,
  { start = [], doubles = {} } = {},
) {
  const contents = entries
    .map((entry) => "export * from " + JSON.stringify("./" + file(entry)) + ";")
    .join("\n");
  const result = await build({
    stdin: { contents, resolveDir: root },
    bundle: true,
    write: false,
    format: "iife",
    globalName: "fixture",
    platform: "browser",
    target: "es2023",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: Object.keys(doubles).length ? [fixtureDoubles(doubles)] : [],
  });
  const calls = start.map((name) => `fixture.${name}();`).join("\n");
  return `(() => {
    ${result.outputFiles[0].text}
    ${calls}
    Object.assign(globalThis, fixture);
    return fixture;
  })();`;
}

export function formSource(entries = [], { start = [], doubles = {} } = {}) {
  return fixtureSource(["tests/helpers/form-page.mjs", ...entries], {
    start: ["observeFixtureForm", ...start],
    doubles: { diagnostics: ["JobsDiagnostics"], ...doubles },
  });
}

export async function uiSource(entries) {
  return (
    `globalThis.CSS ||= {escape: value => String(value).replace(/[^\\w-]/g, c => "\\\\" + c), supports: () => false};
globalThis.matchMedia ||= () => ({matches:false, addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}});
globalThis.ResizeObserver ||= class {observe(){} unobserve(){} disconnect(){}};
globalThis.IntersectionObserver ||= class {observe(){} unobserve(){} disconnect(){}};
globalThis.requestAnimationFrame ||= callback => setTimeout(callback, 0);
globalThis.cancelAnimationFrame ||= clearTimeout;
HTMLElement.prototype.getAnimations ||= () => [];
HTMLElement.prototype.scrollIntoView ||= () => {};
` + (await fixtureSource(entries))
  );
}
