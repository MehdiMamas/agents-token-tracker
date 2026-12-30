// At most two heavy jobs at once per server instance; inside one, queries use the "main" pool (v4 HelperBranches7).
import { AsyncLocalStorage } from "node:async_hooks";

const MAX_HEAVY = 2;
const store = new AsyncLocalStorage<true>();
let active = 0;
const waiting: (() => void)[] = [];

export const inHeavy = () => store.getStore() === true;

export async function runHeavy<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_HEAVY) await new Promise<void>((go) => waiting.push(go)); // the slot is handed over, active stays
  else active++;
  try {
    return await store.run(true, fn);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}
