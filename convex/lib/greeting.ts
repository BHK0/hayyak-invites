/**
 * Titles in the name a guest is addressed by. A name that does not open with a title
 * (الدكتور، المهندس، الشيخ…) can be given الأستاذ; a kunya (أبو محمد) is left as written.
 * Used once to fill the stored "name in the message" of the guests (guests.addDefaultTitles).
 */
export const DEFAULT_TITLE = "الأستاذ";

const TITLES = [
  "الأستاذ", "الأستاذة", "الدكتور", "الدكتورة", "المهندس", "المهندسة", "المحامي", "المحامية",
  "الشيخ", "الشيخة", "الأمير", "الأميرة", "اللواء", "الفريق", "العميد", "العقيد", "المقدم", "الرائد", "النقيب",
  "القاضي", "المستشار", "السفير", "الوزير", "البروفيسور", "الكابتن", "الطيار", "الإعلامي", "الشاعر",
  "معالي", "سعادة", "فضيلة", "سمو", "صاحب", "السيد", "السيدة", "العم", "الخال", "الوالد", "الوالدة", "الأخ", "الأخت",
  "أستاذ", "أستاذة", "دكتور", "دكتورة", "مهندس", "مهندسة", "شيخ",
  "أبو", "أم", "بو",
];

/** Compare without hamza forms, diacritics or tatweel, so «الاستاذ» and «الأُستاذ» both count. */
function fold(s: string) {
  return s
    .replace(/[ً-ْٰـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي");
}

const KNOWN = new Set(TITLES.map(fold));

export function hasTitle(name: string): boolean {
  const first = fold(name.trim()).split(/\s+/)[0] ?? "";
  if (KNOWN.has(first)) return true;
  // abbreviations: «د.» «م/» «أ.» alone or glued to the name
  return /^[ادم][./]/.test(first);
}

export function withTitle(name: string): string {
  const n = name.trim();
  if (!n || hasTitle(n)) return n;
  return `${DEFAULT_TITLE} ${n}`;
}

export function guestGreeting(g: { name: string; greetingName?: string }): string {
  return withTitle(g.greetingName?.trim() || g.name);
}
