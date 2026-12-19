import { responseContractSource } from "../../scripts/build-response-contract.mjs";
import { writeGenerated } from "../../scripts/write-generated.mjs";
import { pathToFileURL } from "node:url";

export async function writeResponseContract() {
  await writeGenerated(
    new URL("../src/manage/saved-response-contract.js", import.meta.url),
    await responseContractSource(),
  );
  await writeGenerated(
    new URL("../src/manage/saved-response-contract.d.ts", import.meta.url),
    "// Generated Saved Response module declaration.\nexport declare const JobsResponseContract: any;\n",
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await writeResponseContract();
}
