import type { Doc } from "../_generated/dataModel";
import { stableHash } from "./hash";
import { personalize, exampleGuest } from "./templates";

export function renderPlan(t: Doc<"templates">, name: string, guest: Doc<"guests"> | null, sample = false) {
  const data = sample ? exampleGuest(t) : guest;
  const shown = personalize(t, name, data);
  return { ...shown, data, hash: stableHash(JSON.stringify([name, shown.values, shown.urls])) };
}
