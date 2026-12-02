// The fixed guest categories, in the order the sheet and the UI show them.
// Shared with the UI (src/ may import this file directly).
export const CATEGORIES = [
  "المدعوين الرئيسيين",
  "المدعوين العامين",
  "المستقبل",
  "الروائع",
  "الكورت",
  "العصف",
  "سلطانة",
  "طموح",
] as const;

export type Category = (typeof CATEGORIES)[number];

export function isCategory(value: string): value is Category {
  return (CATEGORIES as readonly string[]).includes(value);
}

/** Position of a category in the fixed order; unknown categories sort last. */
export function categoryIndex(value: string): number {
  const i = (CATEGORIES as readonly string[]).indexOf(value);
  return i === -1 ? CATEGORIES.length : i;
}
