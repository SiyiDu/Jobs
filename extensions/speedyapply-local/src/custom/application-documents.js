// Keep the existing letter instructions for dedicated letter fields only.
export function letterLabel(label) {
  const text = String(label || "")
    .normalize("NFKC")
    .trim();
  return (
    /^(?:(?:please\s+)?(?:attach|upload|provide|write|paste|enter|submit|include|add)\s+)?(?:(?:your|a|the)\s+)?(?:cover[\s_-]*letter|letter of (?:application|motivation|interest)|motivation(?:al)? letter|求职信|求職信)(?=$|[\s/*:(.,–—-])/i.test(
      text,
    ) &&
    !/\b(?:resume|cv|url|link|portfolio|transcript|reference|recommendation|or other)\b|résumé|简历|履歷/i.test(
      text,
    )
  );
}

export function isCoverLetter(row) {
  if (!["file", "text", "textarea"].includes(row.public.type)) return false;
  const label = row.public.question;
  return (
    (!row.public.required &&
      /\bcover[\s_-]*letter\b|求职信|求職信/i.test(label)) ||
    letterLabel(label) ||
    (/^(?:Unlabelled control|Attach|Upload|Choose file)\s*\*?$/i.test(label) &&
      [row.node.id, row.node.name].some((name) =>
        /^(?:c?cover[_-]?letter)(?:[_-]?(?:file|text))?$/i.test(name),
      ))
  );
}

export function transcriptLabel(label) {
  const text = String(label || "")
    .normalize("NFKC")
    .trim();
  return (
    /^(?:(?:please )?(?:attach|upload|include|submit|provide) )?(?:(?:an?|your|the|most recent|current|latest|academic|official|unofficial|college|university|school|undergraduate|graduate|student|pdf|copy of) )*(?:transcripts?\b|成绩单|成績單)/i.test(
      text,
    ) &&
    !/\b(?:resume|cv|cover|portfolio|video|interview|audio|or other)\b|résumé/i.test(
      text,
    )
  );
}
export const isTranscript = (row) =>
  row.public.type === "file" && transcriptLabel(row.public.question);
// Original documents stay with the site adapter (resume) or the bound
// Profile (transcript). Mixed/ambiguous requests cannot fall back to prose.
export function originalUpload(node, question) {
  const identity = [node.id, node.name, node.getAttribute("data-ui")]
    .join(" ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ");
  return /\b(?:resume|cv|curriculum vitae|transcripts?)\b|résumé|简历|履歷|成绩单|成績單/i.test(
    question + " " + identity,
  );
}

export function isDraftField(row) {
  if (row.public.type !== "file") return isCoverLetter(row);
  const {
    node,
    public: { question },
  } = row;
  return (
    node.matches('input[type="file"]') &&
    !originalUpload(node, question) &&
    (isCoverLetter(row) ||
      (!!question &&
        !/^(?:Unlabelled control|Attach|Upload|Choose file|Select file)\s*\*?$/i.test(
          question,
        )))
  );
}

export function wantsDocument(row) {
  const field = row.public;
  if (
    field.required !== true ||
    field.filled ||
    field.dependencyBlocked ||
    field.commitState === "unconfirmed" ||
    (field.conditional && !field.conditional.active) ||
    /\b(?:optional|not required|if applicable)\b|选填|非必填/i.test(
      field.question,
    )
  )
    return false;
  if (field.type !== "file") return field.supported;
  if (
    !row.node.matches('input[type="file"]') ||
    row.node.files?.length ||
    /\breplace file\b|替换文件/i.test(field.question)
  )
    return false;
  const accept = String(row.node.accept || "").trim();
  return (
    !accept ||
    accept
      .split(",")
      .some((type) =>
        /^(?:\.pdf|application\/(?:pdf|\*)|\*\/\*)$/i.test(type.trim()),
      )
  );
}

// The answer service drafts prose. Keep the original control and its shape
// locally so that only the matching upload can receive the rendered PDF.
export function documentField(row, field) {
  if (!isCoverLetter(row))
    return {
      ...field,
      type: "textarea",
      documentDraft: true,
      question: [
        "Decide from the employer request and instructions what this upload needs.",
        "Only draft a new applicant-authored one-page PDF if it can fully satisfy the request using real Profile facts and the requested number of entries.",
        "Return unknown and explain what is missing if unclear, facts are insufficient, or an existing original, evidence, third-party statement or incompatible format is needed.",
        "Never invent people, contacts, work, permissions or links. Consent to contact someone does not supply their details. No placeholders, promises to provide later or substitute documents.",
        "For a complete document return draft. Use the form language. First line: short document title (up to 80 characters). Write concise, professional plain text. Use a blank line between entries, single line breaks within each entry. No Markdown, commentary or contact header. Aim for at most 300 words.",
        "Employer field: " + field.question,
      ].join(" "),
    };
  const limit = row.node.maxLength;
  const format =
    row.public.type === "text"
      ? "Use one paragraph."
      : "Use plain text with paragraph breaks, a greeting and a signed closing.";
  return {
    ...field,
    type: "textarea",
    documentDraft: true,
    question: [
      "Cover letter for this specific job. Draft the complete letter in the form language, ready to send.",
      "Connect one or two concrete experiences from the applicant's Profile to the role. Use only known facts. No placeholders, Markdown, commentary or address block.",
      format,
      "Aim for 180–250 words unless the employer specifies otherwise.",
      limit > 0 ? "Maximum " + limit + " characters." : "",
      "Employer field: " + field.question,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

export function usableDocument(answer, row) {
  const value = answer.value;
  return (
    typeof value === "string" &&
    !!value.trim() &&
    value.length <= 4000 &&
    !(row.node.maxLength > 0 && value.length > row.node.maxLength) &&
    !/\[(?:insert|your|company|name|applicant|hiring manager|position|job title)|\{\{|<placeholder>|^```/im.test(
      value,
    ) &&
    answer.source !== "saved"
  );
}
