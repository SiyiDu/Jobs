// The value of one Profile entry the answer service chose by its path. The
// service names an entry it may not see (the email, a contact number); the
// page's own Profile snapshot supplies the value. Nothing is inferred here.
export function profileEntry(profile, path) {
  const text = (value) =>
    typeof value === "string" && value.trim()
      ? value.trim()
      : typeof value === "number" && Number.isFinite(value)
        ? String(value)
        : null;
  const name = profile?.nameData || {},
    address = profile?.addressData || {};
  const joined = (values, separator) => {
    const parts = values.map(text).filter(Boolean);
    return parts.length ? parts.join(separator) : null;
  };
  if (path === "nameData.fullName")
    return joined([name.firstName, name.middleName, name.lastName], " ");
  if (path === "addressData.fullAddress")
    return text(address.line1) && text(address.city)
      ? joined(
          [
            address.line1,
            address.line2,
            address.city,
            address.state,
            address.postalCode,
            address.country,
          ],
          ", ",
        )
      : null;
  if (path === "addressData.cityState")
    return text(address.city) && text(address.state)
      ? joined([address.city, address.state], ", ")
      : null;
  if (path === "addressData.cityStatePostal")
    return text(address.city) && text(address.state) && text(address.postalCode)
      ? `${text(address.city)}, ${text(address.state)} ${text(address.postalCode)}`
      : null;
  if (!/^[A-Za-z]+(?:\.(?:\d{1,2}|[A-Za-z]+)){1,3}$/.test(String(path || "")))
    return null;
  let value = profile;
  for (const part of path.split("."))
    value = value == null ? undefined : value[part];
  return text(value);
}
