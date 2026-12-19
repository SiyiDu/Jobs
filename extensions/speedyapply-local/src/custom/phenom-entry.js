// The Radancy job number and Phenom jobSeqNo have different namespaces.
// Only a matching job link on the posting may connect them.
export function radancyPosting(value) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (
    url.origin !== "https://www.disneycareers.com" ||
    url.username ||
    url.password
  )
    return null;
  return url.pathname.match(
    /^\/[a-z-]+\/job\/[^/]+\/[^/]+\/(?<org>\d+)\/(?<job>\d+)\/?$/i,
  )?.groups;
}

export function phenomApplication(value) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (
    url.origin !== "https://join.disneycareers.com" ||
    url.username ||
    url.password
  )
    return null;
  const step = url.pathname.match(/^\/global\/en\/(apply|hvhapply)\/?$/)?.[1];
  const ids = url.searchParams.getAll("jobSeqNo");
  return step && ids.length === 1 && /^[a-z0-9]+$/i.test(ids[0])
    ? { step, id: ids[0] }
    : null;
}
