// The group and the trip that the user picked last. The group page and the planning page share them,
// and a reload keeps them. `sessionStorage` belongs to one browser tab, so two tabs can show two
// groups. It holds ids only. The pages use an id only if the API lists it for the signed-in account.

type Selection = 'group' | 'trip';

const keyOf = (what: Selection) => `atp.selected-${what}`;

export function selectedId(what: Selection): string | null {
  try {
    return sessionStorage.getItem(keyOf(what));
  } catch {
    return null; // The browser blocks the storage. The pages then start with the first item.
  }
}

export function rememberSelected(what: Selection, id: string): void {
  try {
    sessionStorage.setItem(keyOf(what), id);
  } catch {
    // The same case as above. Only the reload forgets the choice.
  }
}

/** The item that the user picked last, or else the first one. */
export function pickSelected<Item extends { id: string }>(
  what: Selection,
  items: readonly Item[],
): Item | null {
  const id = selectedId(what);
  return items.find((item) => item.id === id) ?? items[0] ?? null;
}
