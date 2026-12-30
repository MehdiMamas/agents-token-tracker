export const pctTick = (v: number) => `${Number.isInteger(v) ? v : Number(v.toFixed(1))}%`;
