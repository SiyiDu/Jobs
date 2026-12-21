import { PDFDocument, StandardFonts, grayscale } from "../pdf-lib.js";

// Render in the extension worker. Keep the page bundle free of PDF utilities.
// A glyph the built-in font cannot represent fails the upload rather than
// silently changing a name. No external resources or file-system writes.
// A preset title preserves the layout of an existing template. For a free
// draft the first line is both the visible document heading and file stem.
export async function generateDocument({ text, title = "" }, profile) {
  const paragraphs = text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim());
  const documentTitle = title || paragraphs.shift();
  const headingText =
    !title && (profile.nameData?.firstName || profile.nameData?.lastName)
      ? documentTitle
      : "";
  if (!documentTitle || documentTitle.length > 80 || !paragraphs.length)
    throw Error("Missing document title or body");
  const stem = documentTitle
    .replace(/[^\p{L}\p{N} -]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!stem) throw Error("Invalid document title");
  const fileName =
    (/^(?:con|aux|prn|nul|com\d|lpt\d)$/i.test(stem) ? "Document" : stem) +
    ".pdf";
  const pdf = await PDFDocument.create();
  pdf.setTitle(documentTitle);
  const body = await pdf.embedFont(StandardFonts.TimesRoman);
  const heading = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const name = [profile.nameData?.firstName, profile.nameData?.lastName]
    .filter(Boolean)
    .join(" ")
    .trim();
  const email = profile.contactData?.email || "";
  // US Letter, one-inch margins. Use only black text, with weight and
  // spacing to distinguish the heading from the document body.
  const width = 468;
  const startY = email ? 666 : 684;
  function layout(size) {
    const lines = [];
    let y = startY;
    if (headingText) {
      if (heading.widthOfTextAtSize(headingText, size + 2) > width) return null;
      y -= size + 12;
    }
    // Keep entries together. A blank line separates entries, while single
    // newlines within one entry retain normal line spacing.
    let gap = 0;
    for (const paragraph of paragraphs) {
      if (!paragraph) {
        if (lines.length && !title) gap = 12;
        continue;
      }
      y -= gap;
      gap = title ? 9 : 0;
      let line = "";
      for (const word of paragraph.split(/\s+/)) {
        const next = line ? line + " " + word : word;
        if (body.widthOfTextAtSize(next, size) <= width) line = next;
        else {
          if (!line || body.widthOfTextAtSize(word, size) > width) return null;
          lines.push({ text: line, y });
          y -= size * 1.38;
          line = word;
        }
      }
      lines.push({ text: line, y });
      y -= size * 1.38;
    }
    return lines.at(-1)?.y >= 75 ? lines : null;
  }
  for (const size of [12, 11.5, 11, 10.5, 10]) {
    const lines = layout(size);
    if (!lines) continue;
    const page = pdf.addPage([612, 792]);
    const ink = grayscale(0);
    const header = name || documentTitle;
    if (
      heading.widthOfTextAtSize(header, 16) > width ||
      body.widthOfTextAtSize(email, 11) > width
    )
      throw Error("Header too long");
    page.drawText(header, {
      font: heading,
      size: 16,
      x: 72,
      y: 708,
      color: ink,
    });
    if (email)
      page.drawText(email, {
        font: body,
        size: 11,
        x: 72,
        y: 691,
        color: ink,
      });
    if (headingText)
      page.drawText(headingText, {
        font: heading,
        size: size + 2,
        x: 72,
        y: startY,
        color: ink,
      });
    for (const line of lines)
      page.drawText(line.text, {
        font: body,
        size,
        x: 72,
        y: line.y,
        color: ink,
      });
    return { fileName, base64: await pdf.saveAsBase64() };
  }
  throw Error("Document does not fit on one page");
}

// Render only answers matched to this Profile and field by the worker.
// An unusable draft never discards the other answers in the batch.
export async function renderDocumentAnswers(answers, uploads, profile) {
  for (const answer of answers || []) {
    const upload = uploads.find((item) => item.fieldId === answer.fieldId);
    if (
      !answer.requestBinding ||
      !upload ||
      (answer.kind !== "draft" &&
        !(upload.title && answer.kind === "answer")) ||
      typeof answer.value !== "string" ||
      answer.value.length > 4000 ||
      answer.source === "saved"
    )
      continue;
    try {
      answer.documentPdf = await generateDocument(
        { text: answer.value, title: upload.title },
        profile,
      );
    } catch {
      // Report this attachment alone as unfinished. Never log draft text.
      answer.documentPdf = null;
    }
  }
}
