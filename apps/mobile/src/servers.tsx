// The saved servers and which one is active. Everything is in the secure store: an index
// (id, name, url) under one item and each key under its own, so no item nears the size limit.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { createApi, errorMessage, type Api, type Server } from './api';
import { secureDelete, secureGet, secureSet } from './secure';

const INDEX = 'hqvm.servers';
const ACTIVE = 'hqvm.active';
const keyItem = (id: string) => `hqvm.key.${id}`;
type Entry = Omit<Server, 'key'>;

interface Ctx {
  loaded: boolean;
  loadError: string | null;
  servers: Server[];
  active: Server | null;
  api: Api | null;
  add: (s: Omit<Server, 'id'>) => Promise<Server>;
  remove: (id: string) => Promise<void>;
  setActive: (id: string) => Promise<void>;
}
const ServersContext = createContext<Ctx | null>(null);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function ServersProvider({ children }: { children: React.ReactNode }) {
  const [servers, setServers] = useState<Server[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const index: Entry[] = JSON.parse((await secureGet(INDEX)) || '[]');
        const out: Server[] = [];
        for (const e of index) {
          const key = await secureGet(keyItem(e.id));
          if (key) out.push({ ...e, key });
        }
        setServers(out);
        const a = await secureGet(ACTIVE);
        setActiveId(out.some((s) => s.id === a) ? a : out[0]?.id ?? null);
      } catch (e) {
        setLoadError('could not read saved servers from the secure store: ' + errorMessage(e));
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  const saveIndex = (list: Server[]) => secureSet(INDEX, JSON.stringify(list.map(({ id, name, url }) => ({ id, name, url }))));

  const add = useCallback(async (s: Omit<Server, 'id'>) => {
    const server: Server = { ...s, id: newId() };
    await secureSet(keyItem(server.id), server.key);
    const next = [...servers, server];
    await saveIndex(next);
    await secureSet(ACTIVE, server.id);
    setServers(next);
    setActiveId(server.id);
    return server;
  }, [servers]);

  const remove = useCallback(async (id: string) => {
    const next = servers.filter((s) => s.id !== id);
    await saveIndex(next);
    await secureDelete(keyItem(id));
    setServers(next);
    if (activeId === id) {
      const a = next[0]?.id ?? null;
      setActiveId(a);
      if (a) await secureSet(ACTIVE, a); else await secureDelete(ACTIVE);
    }
  }, [servers, activeId]);

  const setActive = useCallback(async (id: string) => {
    setActiveId(id);
    await secureSet(ACTIVE, id);
  }, []);

  const active = useMemo(() => servers.find((s) => s.id === activeId) ?? null, [servers, activeId]);
  const api = useMemo(() => (active ? createApi(active) : null), [active]);
  const value = useMemo(() => ({ loaded, loadError, servers, active, api, add, remove, setActive }), [loaded, loadError, servers, active, api, add, remove, setActive]);
  return <ServersContext.Provider value={value}>{children}</ServersContext.Provider>;
}

export function useServers(): Ctx {
  const v = useContext(ServersContext);
  if (!v) throw new Error('useServers outside ServersProvider');
  return v;
}
