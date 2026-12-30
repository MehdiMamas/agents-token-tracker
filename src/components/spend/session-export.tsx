"use client";
import { createContext, useContext, type ReactNode } from "react";

const Allowed = createContext(false);
export function SessionExportAccess({ allowed, children }: { allowed: boolean; children?: ReactNode }) {
  return <Allowed.Provider value={allowed}>{children}</Allowed.Provider>;
}

export const useSessionExport = () => useContext(Allowed);
