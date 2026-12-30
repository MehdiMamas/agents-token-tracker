const MAX_ENTRIES = 200;
const all: { clear(): void }[] = [];

export function ttlCache<T>(ttlMs: number) {
  const map = new Map<string, { at: number; p: Promise<T> }>();
  const get = (key: string, load: () => Promise<T>, now = Date.now()): Promise<T> => {
    const hit = map.get(key);
    if (hit && now - hit.at < ttlMs) return hit.p;
    const p = load();
    map.delete(key);
    map.set(key, { at: now, p });
    p.catch(() => { if (map.get(key)?.p === p) map.delete(key); });
    while (map.size > MAX_ENTRIES) map.delete(map.keys().next().value as string);
    return p;
  };
  get.drop = (key: string) => map.delete(key);
  get.clear = () => map.clear();
  all.push(get);
  return get;
}
export const clearTtlCaches = () => all.forEach((c) => c.clear());

const api = ttlCache<unknown>(30_000);
export const cachedApi = <T>(person: string, input: string, load: () => Promise<T>) => api(`${person}|${input}`, load) as Promise<T>;
