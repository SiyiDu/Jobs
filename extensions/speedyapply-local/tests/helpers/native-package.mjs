import { build } from "esbuild";
import { Script } from "node:vm";
import { buildPackage } from "../../scripts/build.mjs";
import { after } from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
let pending;
export async function nativePackage() {
  const stage = process.env.JOBS_ROUTING_PACKAGE_DIR;
  if (stage) return { stage };
  return (pending ||= buildPackage());
}
after(async () => {
  const pkg = await pending?.catch(() => null);
  if (pkg) await fs.rm(pkg.stage, { recursive: true, force: true });
});

async function moduleFixture(stage, filename) {
  // JSDOM has no extension module loader. Link the installed module
  // in memory, resolving shared contracts relative to the extension root.
  return (
    await build({
      entryPoints: [path.resolve(stage, filename)],
      preserveSymlinks: true,
      bundle: true,
      write: false,
      plugins: [
        {
          name: "extension-root",
          setup(builder) {
            builder.onResolve(
              { filter: /\/services\/jobs-radar\/contracts\// },
              ({ path: spec }) => ({
                path: path.resolve(
                  stage,
                  spec.slice(spec.indexOf("services/")),
                ),
              }),
            );
          },
        },
      ],
    })
  ).outputFiles[0].text;
}

export async function packagedScript(filename, { esm = false } = {}) {
  const { stage } = await nativePackage();
  const source = esm
    ? await moduleFixture(stage, filename)
    : await fs.readFile(path.join(stage, filename), "utf8");
  const script = new Script(source, { filename });
  return (dom) => script.runInContext(dom.getInternalVMContext());
}

export function supportView(w) {
  w.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  });
  w.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  w.CSS = { escape: (value) => String(value), supports: () => false };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLElement.prototype.scrollTo = () => {};
  w.HTMLElement.prototype.getAnimations = () => [];
  w.IntersectionObserver = w.ResizeObserver;
}
