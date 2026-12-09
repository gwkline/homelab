// rule: no-clamp
export const reading = (raw: number): number => Math.min(100, raw);
