import { tmpdir } from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { generateContracts } from "./generate-contracts.mjs";
import { buildPopup } from "./build-popup.mjs";
import { checkAdapterBoundaries } from "./adapter-boundaries.mjs";
const root = path.resolve(import.meta.dirname, "..");
export async function buildPackage({
  local = false,
  development = false,
} = {}) {
  await Promise.all([generateContracts(), checkAdapterBoundaries(root)]);
  const { applicationMatches } = await import("../source/configuration.js");
  const brand = JSON.parse(
    await fs.readFile(
      new URL(
        "../../../services/jobs-radar/config/brand.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const template = JSON.parse(
    await fs.readFile(path.join(root, "src/manifest.json"), "utf8"),
  );
  // Local builds write only the assets Chrome needs, in place. Standalone
  // exports and tests get a disposable copy outside the checkout.
  const live = local || development;
  const stage = live
    ? path.join(root, development ? "artifacts/development" : "dist")
    : await fs.mkdtemp(path.join(tmpdir(), "jobs-extension-"));
  try {
    await fs.mkdir(stage, { recursive: true });
    if (live && (await fs.realpath(stage)) !== stage)
      throw Error(
        "Expected the local extension directory inside this checkout",
      );
    for (const name of [
      "source",
      "src/custom",
      "services/jobs-radar/contracts",
    ]) {
      const from = path.resolve(
        root,
        name.startsWith("services/") ? "../.." : ".",
        name,
      );
      const to = path.join(stage, name);
      await fs.mkdir(path.dirname(to), { recursive: true });
      if (live) {
        const target = await fs.readlink(to).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
        if (target === from) continue;
        if (target) await fs.unlink(to);
        await fs.symlink(from, to, "junction");
      } else
        await fs.cp(from, to, {
          recursive: true,
          filter: async (file) =>
            file.endsWith(".js") || (await fs.lstat(file)).isDirectory(),
        });
    }
    // Node uses the re-exports in src/. Chrome uses the libraries' prebuilt
    // browser files. date-fns exposes its API in the isolated content world.
    await fs.copyFile(
      path.join(root, "node_modules/pdf-lib/dist/pdf-lib.esm.min.js"),
      path.join(stage, "src/pdf-lib.js"),
    );
    const dates = await fs.readFile(
      path.join(root, "node_modules/date-fns/cdn.min.js"),
      "utf8",
    );
    await fs.writeFile(
      path.join(stage, "src/date-fns.js"),
      dates + "\nexport const { format, parse } = window.dateFns;\n",
    );
    await build({
      absWorkingDir: root,
      entryPoints: {
        "review-ui": "source/entries/review-ui.js",
        "diagnostics-ui": "src/custom/diagnostics-ui.js",
      },
      outdir: path.join(stage, "custom"),
      format: "esm",
      bundle: true,
      minifyWhitespace: !development,
      minifySyntax: !development,
      target: "chrome120",
      define: { "process.env.NODE_ENV": '"production"' },
    });
    await buildPopup(root, stage);
    // Chrome reads manifest content scripts from regular files at startup.
    // Only these classic scripts need to live physically inside the install.
    await fs.cp(path.join(root, "src/startup"), path.join(stage, "startup"), {
      recursive: true,
    });
    await fs.copyFile(
      path.join(root, "src/custom/select-state.js"),
      path.join(stage, "startup/select-state.js"),
    );
    await fs.cp(path.join(root, "src/icon"), path.join(stage, "icon"), {
      recursive: true,
    });
    for (const name of ["popup.html", "console.html", "diagnostics.html"])
      await fs.copyFile(path.join(root, "src", name), path.join(stage, name));
    await fs.copyFile(
      path.join(root, "src/custom/diagnostics-ui.css"),
      path.join(stage, "custom/diagnostics-ui.css"),
    );
    const manifest = {
      ...template,
      name: brand.name,
      description: brand.extensionDescription,
      version: "3.0.0",
      background: {
        service_worker: "source/entries/background.js",
        type: "module",
      },
      action: { default_title: brand.name },
      side_panel: { default_path: "popup.html" },
      commands: {
        "open-console": {
          suggested_key: { default: "Alt+Shift+J" },
          description: "打开答题台（所有投递页面的待答问题）",
        },
      },
      minimum_chrome_version: "120",
      web_accessible_resources: [
        {
          resources: [
            "custom/popup.css",
            "custom/review-ui.js",
            "source/entries/content.js",
            "source/entries/review-surface.js",
            "source/content/*.js",
            "src/custom/*.js",
            "src/date-fns.js",
            "services/jobs-radar/contracts/stable-json.js",
          ],
          matches: [
            "https://*/*",
            ...applicationMatches
              .filter((pattern) => pattern.startsWith("*://"))
              .map((pattern) => "http://" + pattern.split("/")[2] + "/*"),
          ],
        },
        {
          resources: ["services/jobs-radar/contracts/client-headers.js"],
          matches: [new URL(brand.website).origin + "/*"],
        },
      ],
      content_scripts: [
        {
          matches: [
            "https://*.myworkdayjobs.com/*",
            "https://*.myworkdaysite.com/*",
          ],
          all_frames: true,
          run_at: "document_start",
          world: "MAIN",
          js: ["startup/workday-page-state.js"],
        },
        {
          matches: [
            "https://*.applytojob.com/*",
            "https://*.theresumator.com/*",
          ],
          all_frames: true,
          run_at: "document_start",
          js: ["startup/select-state.js", "startup/observe-select.js"],
        },
        {
          matches: applicationMatches,
          all_frames: true,
          run_at: "document_idle",
          js: ["startup/load-content.js"],
        },
        {
          matches: [new URL(brand.website).origin + "/*"],
          run_at: "document_idle",
          js: ["startup/load-site.js"],
        },
      ],
    };
    if (development) {
      delete manifest.key;
      manifest.name += " · Development";
      manifest.action.default_title = manifest.name;
    }
    await fs.writeFile(
      path.join(stage, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
    );
    return { stage };
  } catch (error) {
    if (!live) await fs.rm(stage, { recursive: true, force: true });
    throw error;
  }
}
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  console.log(
    JSON.stringify(
      await buildPackage({
        local: process.argv.includes("--local"),
        development: process.argv.includes("--development"),
      }),
    ),
  );
}
