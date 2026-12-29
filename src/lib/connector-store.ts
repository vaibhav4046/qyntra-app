import { create } from "zustand";
import { CONNECTORS, type QConnector } from "@/lib/data";

const LS_KEY = "qyntra:connectors:v2";

function loadFromLS(): QConnector[] {
  if (typeof window === "undefined") return CONNECTORS;
  try {
    const saved = localStorage.getItem(LS_KEY);
    if (saved) {
      const map = JSON.parse(saved) as { id: string; on: boolean; count: number }[];
      const byId = Object.fromEntries(map.map((m) => [m.id, m]));
      return CONNECTORS.map((x) => (byId[x.id] ? { ...x, ...byId[x.id] } : x));
    }
  } catch {}
  return CONNECTORS;
}

function persistToLS(conns: QConnector[]) {
  if (typeof window === "undefined") return;
  localStorage.setItem(LS_KEY, JSON.stringify(conns.map((c) => ({ id: c.id, on: c.on, count: c.count }))));
}

interface ConnectorStore {
  connectors: QConnector[];
  syncing: Record<string, boolean>;
  init: () => void;
  /** Real counts and switches from the server, for signed-in users outside demo mode. */
  loadStatus: () => Promise<void>;
  toggle: (c: QConnector) => void;
}

export const useConnectorStore = create<ConnectorStore>((set, get) => ({
  connectors: CONNECTORS,
  syncing: {},
  init: () => {
    set({ connectors: loadFromLS() });
  },
  loadStatus: async () => {
    try {
      const res = await fetch("/api/connectors/status");
      if (!res.ok) return;
      const { connectors } = (await res.json()) as { connectors: Record<string, { on: boolean; count: number }> };
      set({ connectors: CONNECTORS.map((c) => ({ ...c, ...(connectors[c.id] ?? { on: false, count: 0 }) })) });
    } catch {}
  },
  toggle: (c: QConnector) => {
    const next = get().connectors.map((x) => (x.id === c.id ? { ...x, on: !x.on } : x));
    set({ connectors: next });
    persistToLS(next);
    // The daily sync reads this switch, so save it on the server too.
    fetch("/api/connectors/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: c.id, on: !c.on }),
    }).catch(() => {});
  },
}));
