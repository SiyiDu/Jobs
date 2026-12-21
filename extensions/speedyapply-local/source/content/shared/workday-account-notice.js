export function workdayAccountNotice(doc, root, signingIn, visible) {
  if (
    !root ||
    !/verify\s+your|verification\s+email|wrong\s+email|account\s+(?:might\s+be|is)\s+locked/i.test(
      root.textContent,
    )
  )
    return "";
  const walker = doc.createTreeWalker(
    root,
    doc.defaultView.NodeFilter.SHOW_TEXT,
  );
  for (let text; (text = walker.nextNode());) {
    const message = text.nodeValue.trim().replace(/\s+/g, " ");
    const node = text.parentElement;
    const verify =
      /^(?:please )?verify your (?:account|email(?: address)?)(?:[.!]?$| before | to continue)|\bverification email (?:has been|was) sent\b|\blink in (?:the |your )?email to verify your account\b/i.test(
        message,
      );
    const denied =
      signingIn &&
      /\b(?:wrong email(?: address)? or password|account (?:might be|is) locked)\b/i.test(
        message,
      );
    if (
      (!verify && !denied) ||
      node.closest(
        'script,style,textarea,button,[role="button"],[data-jobs-ui],[data-jobs-owner],[data-automation-id="jobPostingDescription"]',
      ) ||
      !visible(node)
    )
      continue;
    return verify ? "account-verification" : "sign-in-denied";
  }
  return "";
}
