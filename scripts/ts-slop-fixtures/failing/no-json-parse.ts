// rule: no-json-parse
export const read = (text: string): unknown => JSON.parse(text);
