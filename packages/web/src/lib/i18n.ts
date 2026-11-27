// Translation-ready copy. Every string a person reads is written as t("area.key", "English"):
// the key names the string for a future catalogue, the second argument is the English copy.
// There is no catalogue yet, so t() returns the English text with {placeholders} filled in.
// Keeping the call shape now means adding a language later touches this file only.

export type TVars = Readonly<Record<string, string | number>>;

export function t(key: string, english: string, vars?: TVars): string {
  void key;
  if (!vars) return english;
  return english.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}
