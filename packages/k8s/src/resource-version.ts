// The one definition of a usable resourceVersion, applied where each value
// enters: the list, a bookmark and an object. It is opaque, so all that is
// asked is that it names something and can be sent back in a query.
import { Option, Schema } from "effect";

export const ResourceVersion = Schema.String.check(
  // A lone surrogate is not text a URL can carry.
  Schema.makeFilter(
    (text: string) => text.trim() !== "" && !/\p{Surrogate}/u.test(text)
  )
).pipe(Schema.brand("ResourceVersion"));
export type ResourceVersion = typeof ResourceVersion.Type;

const decode = Schema.decodeUnknownOption(ResourceVersion);

export const usableVersion = (value: unknown): ResourceVersion | undefined =>
  Option.getOrUndefined(decode(value));
