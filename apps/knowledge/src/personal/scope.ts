export type PersonalScope = "manual";

export const admitPersonalSource = (input: unknown): PersonalScope | null =>
  input === "manual" ? "manual" : null;

export interface PersonalSource {
  readonly ownerId: string;
  readonly sourceId: string;
}

const isId = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && value === value.trim();

export const eligible = (input: unknown, source: PersonalSource): boolean =>
  isId(source.ownerId) &&
  isId(source.sourceId) &&
  typeof input === "object" &&
  input !== null &&
  !Array.isArray(input) &&
  Object.hasOwn(input, "scope") &&
  "scope" in input &&
  admitPersonalSource(input.scope) === "manual" &&
  Object.hasOwn(input, "ownerId") &&
  "ownerId" in input &&
  input.ownerId === source.ownerId &&
  Object.hasOwn(input, "sourceId") &&
  "sourceId" in input &&
  input.sourceId === source.sourceId;
