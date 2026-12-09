// rule: no-fetch
export const load = (url: string): Promise<unknown> => fetch(url);
