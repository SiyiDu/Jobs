import { emailVerificationSelector } from "./email-verification.js";

export function unrecognizedFields({ ctx, scan }) {
  const {
    textOnly,
    visible,
    root,
    text,
    platform,
    boxSelector,
    labelled,
    question,
    titleSelector,
    doc,
  } = ctx;
  const interactiveSelector =
    'input,select,textarea,button,[role],[contenteditable]:not([contenteditable="false"])';
  const unownedSelector =
    '[role="textbox"],[role="searchbox"],[role="switch"],[role="spinbutton"],[role="slider"],[role="radio"],[role="listbox"],' +
    '[aria-haspopup]:not([aria-haspopup="false"]),[contenteditable]:not([contenteditable="false"]),[aria-required="true"],[required]';
  const inline = "span,abbr,sup,strong,b,em,i,small";
  const excluded = (node) =>
    !!node.closest(
      `[data-jobs-diagnostics],[id^="jobs-"],[class^="jobs-"],${emailVerificationSelector}`,
    );
  // Uploads belong to the adapter's resume step; after a file is attached
  // the widget may no longer contain its input.
  const uploadClass =
    /(?:^|[-_])(?:file|upload|dropzone|attachment)s?(?:[-_]|$)/i;
  const secretBlock = (block) =>
    block.querySelector('input[type="password"],input[type="file"]') ||
    /password|passcode|verification code|social security|\bssn\b/i.test(
      textOnly(block).slice(0, 400),
    ) ||
    [block, ...block.querySelectorAll("[class]")].some((node) =>
      [...node.classList].some((name) => uploadClass.test(name)),
    );
  function outline(node, depth = 0, budget = { count: 0 }) {
    if (budget.count >= 24 || depth > 3 || node.nodeType !== 1) return [];
    budget.count++;
    const attrs = [
      "role",
      "type",
      "aria-haspopup",
      "aria-expanded",
      "aria-required",
      "contenteditable",
      "tabindex",
    ]
      .filter((name) => node.hasAttribute(name))
      .map(
        (name) => `[${name}=${String(node.getAttribute(name)).slice(0, 20)}]`,
      )
      .join("");
    const classes = [...node.classList]
      .filter((name) => /^[a-zA-Z_][\w-]{0,40}$/.test(name))
      .slice(0, 3)
      .map((name) => "." + name)
      .join("");
    return [
      "  ".repeat(depth) +
        node.localName +
        classes +
        attrs +
        (visible(node) ? "" : " (hidden)") +
        (node.shadowRoot ? " (shadow)" : ""),
      ...[...node.children].flatMap((child) =>
        outline(child, depth + 1, budget),
      ),
    ];
  }
  function unrecognized(rows = scan()) {
    const scope = root();
    if (!scope) return [];
    const covered = rows
      .flatMap((row) => [row.node, ...(row.group || [])])
      .filter(Boolean);
    const holds = (block) =>
      covered.some(
        (node) =>
          block === node || block.contains(node) || node.contains(block),
      );
    // A question's block: the title's or element's own wrapper, climbing only
    // through wrappers that hold nothing else (a label alone in its column).
    const blockOf = (start) => {
      let node = start.parentElement;
      for (
        let depth = 0;
        node && node !== scope && depth < 3 && node.children.length < 2;
        depth++
      )
        node = node.parentElement;
      return node;
    };
    const found = [],
      blocks = new Set();
    const report = (block, question, reason) => {
      if (
        found.length >= 20 ||
        !block ||
        blocks.has(block) ||
        holds(block) ||
        excluded(block) ||
        secretBlock(block)
      )
        return;
      blocks.add(block);
      found.push({
        node: block,
        question: text(question).slice(0, 200) || "Unlabelled question",
        reason,
        structure: outline(block).join("\n").slice(0, 800),
      });
    };
    // Interactive elements that the scanner did not read.
    const scopes = [scope, ...(platform.fieldRoots?.(scope) || [])];
    for (const node of scopes.flatMap((part) => [
      ...part.querySelectorAll(unownedSelector),
    ])) {
      if (
        !visible(node) ||
        node.disabled ||
        holds(node) ||
        excluded(node) ||
        platform.skip?.(node, ctx) ||
        node.matches(
          'input[type="hidden"],input[type="password"],input[type="file"],input[type="submit"],input[type="button"],input[type="reset"],input[type="image"],button:not([aria-haspopup])',
        )
      )
        continue;
      const block = node.closest(boxSelector) || blockOf(node);
      report(
        block,
        labelled(node) ||
          question(node) ||
          textOnly(block?.querySelector(titleSelector + ",label")),
        "interactive-without-field",
      );
    }
    // Required markers ("Question *") whose question block holds no field.
    for (const part of scopes) {
      const walker = doc.createTreeWalker(
        part,
        doc.defaultView.NodeFilter.SHOW_TEXT,
      );
      for (let marker; (marker = walker.nextNode()) && found.length < 20;) {
        if (!/[*✱]\s*$/.test(marker.nodeValue)) continue;
        let title = marker.parentElement;
        while (title && title !== scope && title.matches(inline))
          title = title.parentElement;
        if (platform.readOnlySummary?.(title, ctx)) continue;
        if (
          !title ||
          title === scope ||
          !visible(title) ||
          excluded(title) ||
          (title.control && holds(title.control))
        )
          continue;
        const words = textOnly(title)
          .replace(/[*✱]\s*$/, "")
          .trim();
        if (
          words.length < 2 ||
          words.length > 300 ||
          title.querySelector(interactiveSelector)
        )
          continue;
        report(blockOf(title), words, "required-title-without-field");
      }
    }
    return found;
  }

  return { unrecognized };
}
