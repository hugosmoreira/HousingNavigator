function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when `part` appears in `address` as its own word or words. */
function addressNames(address: string, part: string, flags: string): boolean {
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(part)}($|[^\\p{L}\\p{N}])`, `u${flags}`).test(address);
}

/**
 * One line for a provider's location, from the address, city and state on a
 * record. A full street address usually ends with its city and state already,
 * so those are added only when the address does not name them. That keeps
 * "2051 Kaen Road, Oregon City, OR 97045" from being followed by
 * "Oregon City" and "OR" a second time.
 *
 * Records with no address ("Vancouver · WA") and address notes that are not a
 * place, such as "Confidential", keep their city and state.
 */
export function formatProviderLocation({ address, city, state }: {
  address?: string | null;
  city?: string | null;
  state?: string | null;
}): string {
  const street = address?.trim() ?? '';
  const cityName = city?.trim() ?? '';
  const stateCode = state?.trim() ?? '';
  const addressHasCity = Boolean(street && cityName) && addressNames(street, cityName, 'i');
  // State codes such as OR and IN are also ordinary words, so match the case.
  const addressHasState = addressHasCity && Boolean(stateCode) && addressNames(street, stateCode, '');

  return [street, addressHasCity ? '' : cityName, addressHasState ? '' : stateCode]
    .filter(Boolean)
    .filter((value, index, values) => values.indexOf(value) === index)
    .join(' · ');
}
