import { createContext, useContext } from "react";
import type { Backend } from "./Backend";
import type { Role } from "../lib/types";

export const BackendContext = createContext<Backend | null>(null);

export function useBackend(): Backend {
  const b = useContext(BackendContext);
  if (!b) throw new Error("BackendContext missing");
  return b;
}

export const SessionContext = createContext<{ email: string; role: Role } | null>(null);

/** The signed-in, allowed user. Only valid inside the signed-in shell. */
export function useSession() {
  const s = useContext(SessionContext);
  if (!s) throw new Error("SessionContext missing");
  return { ...s, isAdmin: s.role === "admin" };
}
