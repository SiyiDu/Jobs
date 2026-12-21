// Runs in the page world. IXL submits React Hook Form values. Its location
// input can stay empty even after setValue has saved the selected address.
export function readIxlLocation(formSelector) {
  const forms = document.querySelectorAll(formSelector);
  if (forms.length !== 1) return false;
  const pickers = forms[0].querySelectorAll(
    "gmpx-place-picker.lf__place-picker",
  );
  if (pickers.length !== 1) return false;
  const picker = pickers[0];
  const input = picker?.parentElement.querySelector(
    '.location-field input[type="hidden"][name="location"]',
  );
  const place = picker?.value;
  if (
    !input ||
    !place?.id ||
    !place.formattedAddress?.trim() ||
    !place.location
  )
    return false;
  const latitude = place.location.lat(),
    longitude = place.location.lng();
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  const key = Object.keys(input).find((name) =>
    name.startsWith("__reactFiber$"),
  );
  for (
    let fiber = input[key], depth = 0;
    fiber && depth < 40;
    fiber = fiber.return, depth++
  ) {
    const values = fiber.memoizedProps?.value?.control?._formValues;
    if (values && Object.hasOwn(values, "location"))
      return (
        values.location === place.formattedAddress &&
        values.latitude === latitude &&
        values.longitude === longitude
      );
  }
  return false;
}
