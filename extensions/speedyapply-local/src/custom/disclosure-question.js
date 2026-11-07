// Self-identification grammar is shared across sites. A definitions note or
// link, a list of the protected categories, a "describes your status" clause
// or an inclusive history qualifier does not introduce a second personal fact.
export function disclosureQuestion(question) {
  let text = String(question || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s*✱]+$/g, "")
    .replace(/\s*\((?:optional|required)\)([?.:]*)$/, "$1")
    .replace(/\s*\([^()]*\bdefinitions?\b[^()]*\)[?.:]*$/, "")
    .replace(
      /[.?]\s+[^.?]*\b(?:link|definitions?|instructions)\b[^.?]*[.?]?$/,
      "",
    )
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
      / (?:which|that) (?:most accurately|best) describes your status$/,
      "",
    )
    .replace(
      /^(?:what (?:is|are) your|please (?:select|indicate|confirm)(?: from)?(?: (?:the|your))?) /,
      "",
    )
    .replace(
      /^(?:are you|do you identify as(?: one of the following)?|do you (?:have|claim)) /,
      "",
    )
    .replace(/^(?:having )?(?:a |an )/, "")
    .replace(/ \([^()]*\bveterans?\b[^()]*\)$/, "")
    .replace(/(?: ?\/ ?military)? ?status(?:es)?(?: below)?$/, "");
  // Military service alone is not the recorded EEO veteran status; only the
  // protected status may name the U.S. military.
  const veteran =
    /^(?:military )?(?:(protected )(?:u\.?\s?s\.? )?(?:military )?)?veteran(?:s'?|'s)?$/.exec(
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
