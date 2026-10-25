// Self-identification grammar is shared across sites. A definitions link or
// inclusive history qualifier does not introduce a second personal fact.
export function disclosureQuestion(question) {
  let text = String(question || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s*✱]+$/g, "")
    .replace(/\s*\((?:see )?definitions?\)[?.:]*$/, "")
    .replace(/[?.:]+$/, "");
  text = text
    .replace(/\(([^()]*)\)/g, (whole, words) => {
      const tokens = words.split(/[\s/]+/);
      return tokens.includes("or") &&
        tokens.some((word) => ["history", "record"].includes(word)) &&
        tokens.every((word) =>
          ["or", "have", "a", "history", "record", "of", "having"].includes(
            word,
          ),
        )
        ? ""
        : whole;
    })
    .replace(/\s+/g, " ")
    .trim();
  const subject = text
    .replace(
      /^(?:what (?:is|are) your|please (?:select|indicate|confirm)(?: (?:the|your))?) /,
      "",
    )
    .replace(/^(?:are you|do you identify as|do you (?:have|claim)) /, "")
    .replace(/^(?:having )?(?:a |an )/, "")
    .replace(/ status$/, "");
  const veteran = /^(?:military )?(protected )?veteran(?:s'?|'s)?$/.exec(
    subject,
  );
  const topic = veteran
    ? veteran[1]
      ? "protected_veteran"
      : "veteran"
    : subject === "disability"
      ? "disability"
      : null;
  if (!topic) return null;
  return {
    topic,
    field: "employmentData." + (veteran ? "veteran" : "disability"),
    kind: "demographic-boolean",
    ...(topic === "protected_veteran" ? { profileOnly: true } : {}),
  };
}
