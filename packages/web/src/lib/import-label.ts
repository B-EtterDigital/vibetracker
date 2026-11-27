// How imported history is named wherever a provider is named. An import is stored under its
// own provider id ("viberank"), so it is always shown as imported and never as a tool this
// viber's own machine measured. The ids come from the shared core importer.

import { IMPORT_SOURCES, importSourceOfProvider } from "../../../core/src/import/records.ts";
import { t } from "./i18n.ts";

/** "Imported from Viberank" for an import provider; null for a real tool. */
export function importLabel(provider: string): string | null {
  const source = importSourceOfProvider(provider);
  return source ? t("profile.import.label", "Imported from {source}", { source: IMPORT_SOURCES[source].label }) : null;
}

/** One line for a tool card: what an import is and is not. */
export function importBlurb(provider: string): string | null {
  const source = importSourceOfProvider(provider);
  return source
    ? t("profile.import.blurb", "Coding history this viber imported from their public {source} profile: spend per day as {source} lists it. Imported, not measured here, and never counted as operations. Days this machine already recorded are not counted twice.", { source: IMPORT_SOURCES[source].label })
    : null;
}
