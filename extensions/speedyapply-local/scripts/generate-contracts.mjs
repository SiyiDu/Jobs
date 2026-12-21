import fs from "node:fs/promises";
import { writeGenerated } from "../../../services/jobs-radar/scripts/write-generated.mjs";
import { pathToFileURL } from "node:url";
import { writeResponseContract } from "./build-response-contract.mjs";
import { buildProfileContract } from "../../../services/jobs-radar/scripts/build-profile-contract.mjs";
const root = new URL("../", import.meta.url),
  service = new URL("../../../services/jobs-radar/", import.meta.url);
export async function generateContracts() {
  await writeResponseContract();
  await buildProfileContract({ target: "extension" });
  const rules = JSON.parse(
    await fs.readFile(
      new URL("jobs_radar/job_match_rules.json", service),
      "utf8",
    ),
  );
  await writeGenerated(
    new URL("src/custom/job-match-rules.js", root),
    "// Generated from jobs_radar/job_match_rules.json. Do not edit.\nexport const JobsMatchRules=" +
      JSON.stringify(rules) +
      ";\n",
  );
  const outcome = JSON.parse(
    await fs.readFile(
      new URL("jobs_radar/field_outcome.json", service),
      "utf8",
    ),
  );
  await writeGenerated(
    new URL("src/custom/field-outcome-vocabulary.js", root),
    "// Generated from jobs_radar/field_outcome.json. Do not edit.\nexport const JobsFieldOutcomeVocabulary=" +
      JSON.stringify(outcome) +
      ";\n",
  );
  // The rule declarations are the one place a Profile rule is defined. The
  // extension gets each type's rule and category; the answer service gets
  // the wording its page reader names them by.
  const { profileRuleTypes } = await import(
    new URL("src/custom/profile-rules.js", root).href
  );
  const types = profileRuleTypes();
  await writeGenerated(
    new URL("src/custom/question-type-vocabulary.js", root),
    "// Generated from src/custom/profile-rules.js. Do not edit.\nexport const JobsQuestionTypeVocabulary=" +
      JSON.stringify({
        version: 1,
        types: Object.fromEntries(
          types.map(({ id, rule, params, category }) => [
            id,
            {
              rule,
              ...(params ? { params } : {}),
              ...(category ? { category } : {}),
            },
          ]),
        ),
      }) +
      ";\n",
  );
  // The earlier recognition still judges from this list, in its own order.
  const order = JSON.parse(
    await fs.readFile(
      new URL("scripts/earlier-question-type-order.json", root),
      "utf8",
    ),
  );
  const byId = new Map(types.map((type) => [type.id, type]));
  if (types.length !== byId.size || new Set(order).size !== order.length ||
      order.length !== byId.size || order.some((id) => !byId.has(id)))
    throw Error(
      "scripts/earlier-question-type-order.json must list every declared ask once",
    );
  await writeGenerated(
    new URL("jobs_radar/question-types.json", service),
    '{\n  "version": 1,\n  "about": ' +
      JSON.stringify(
        "Generated from extensions/speedyapply-local/src/custom/profile-rules.js. Do not edit. The questions the extension answers with its own code from the Profile, as the earlier recognition (question_types.py) names them. A rule of null names a question that looks like a supported one and is answered by the answer service instead.",
      ) +
      ',\n  "types": [\n' +
      order
        .map((id) => {
          const { says, rule, params, category } = byId.get(id);
          return (
            "    " +
            JSON.stringify({
              id,
              question: says,
              rule,
              ...(params ? { params } : {}),
              ...(category ? { category } : {}),
            })
          );
        })
        .join(",\n") +
      "\n  ]\n}\n",
  );
  const brand = JSON.parse(
    await fs.readFile(new URL("config/brand.json", service), "utf8"),
  );
  await writeGenerated(
    new URL("src/custom/brand.js", root),
    "// Generated from config/brand.json. Do not edit.\nexport const JobsBrand=" +
      JSON.stringify({ ...brand, origin: new URL(brand.website).origin }) +
      ";\n",
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await generateContracts();
