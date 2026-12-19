import fs from "node:fs/promises";

export async function responseContractSource() {
  const rules = JSON.parse(
    await fs.readFile(
      new URL("../jobs_radar/saved_response_contract.json", import.meta.url),
      "utf8",
    ),
  );
  const template = await fs.readFile(
    new URL("../contracts/response-contract.js", import.meta.url),
    "utf8",
  );
  return template.replace(
    "/* SAVED_RESPONSE_CONTRACT */ null",
    JSON.stringify(rules),
  );
}
