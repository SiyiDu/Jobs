// Sources stay in the review UI even when the answer is translated.
export function draftSources(urls) {
  if (!Array.isArray(urls)) return [];
  const links = [];
  for (const value of urls.slice(0, 5)) {
    if (typeof value !== "string" || value.length > 2048) continue;
    let url;
    try {
      url = new URL(value);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.username || url.password) continue;
    links.push({
      href: url.href,
      label: `来源 ${links.length + 1} · ${url.hostname}`,
    });
  }
  return links;
}
