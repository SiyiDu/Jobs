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
    "// Generated from jobs_radar/job_match_rules.json. Do not edit.\nexport var JobsMatchRules;\nlet initialized=false;\nexport function initializeJobMatchRules(){if(initialized)return;initialized=true;JobsMatchRules=" +
      JSON.stringify(rules) +
      ";}\n",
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
  // The extension needs each question type's rule and category; the wording
  // the answer service judges with stays in the service.
  const questionTypes = JSON.parse(
    await fs.readFile(
      new URL("jobs_radar/question-types.json", service),
      "utf8",
    ),
  );
  await writeGenerated(
    new URL("src/custom/question-type-vocabulary.js", root),
    "// Generated from jobs_radar/question-types.json. Do not edit.\nexport const JobsQuestionTypeVocabulary=" +
      JSON.stringify({
        version: questionTypes.version,
        types: Object.fromEntries(
          questionTypes.types.map(({ id, rule, params, category }) => [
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
