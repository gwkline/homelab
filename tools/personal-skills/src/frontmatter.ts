import { Array as Arr, Option, String as Str } from "effect";

// SKILL.md carries YAML frontmatter native harnesses read; cursor and codex
// need the body with the frontmatter removed and the description copied out.
const FENCE = /^---[ \t\r]*$/u;

const afterOpeningFence = (text: string): Option.Option<readonly string[]> => {
  const lines = Str.split(text, "\n");
  return FENCE.test(Arr.headNonEmpty(lines))
    ? Option.some(Arr.tailNonEmpty(lines))
    : Option.none();
};

export const stripFrontmatter = (text: string): string =>
  afterOpeningFence(text).pipe(
    Option.match({
      onNone: () => text,
      onSome: (lines) =>
        Arr.findFirstIndex(lines, (line) => FENCE.test(line)).pipe(
          Option.map((index) => {
            const body = Arr.join(Arr.drop(lines, index + 1), "\n");
            return body === "" || body.endsWith("\n") ? body : `${body}\n`;
          }),
          Option.getOrElse(() => "")
        ),
    })
  );

// The shell tool read only a frontmatter line that began with the field
// name; a nested or indented match was ignored. Keeping that rule avoids
// picking a description from an unrelated block.
export const frontmatterField = (text: string, field: string): string => {
  const prefix = `${field}:`;
  return afterOpeningFence(text).pipe(
    Option.flatMap(
      Arr.findFirst(
        (line: string) => FENCE.test(line) || line.startsWith(prefix)
      )
    ),
    Option.filter(Str.startsWith(prefix)),
    Option.map((line) => line.slice(prefix.length).replace(/^[ \t]*/u, "")),
    Option.getOrElse(() => "")
  );
};
