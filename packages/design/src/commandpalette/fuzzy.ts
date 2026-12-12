// The palette's fuzzy search (DS-31): pure scoring, no regex, no
// locale magic — a match is a subsequence with bonuses for runs and
// word boundaries, and the score is data the caller sorts by. A
// command that does not match is absent; an empty query matches
// everything at zero, so the palette's opening state is the index's
// own order with the caller's recents ranked ahead.

export interface PaletteCommand {
  readonly href?: string | undefined;
  readonly id: string;
  // Extra words a search may use that the title does not carry —
  // "vms" finding "Machines", the words a person actually types.
  readonly keywords?: readonly string[] | undefined;
  readonly section?: string | undefined;
  readonly title: string;
}

// One scored match: the command, the score, and the title's consumed
// positions collapsed into bold spans — the scorer's own arithmetic,
// never a regex.
export interface PaletteMatch {
  // The title's consumed character runs, as [start, end) pairs.
  readonly bold: readonly (readonly [number, number])[];
  readonly command: PaletteCommand;
  readonly score: number;
}

const EMPTY_BOLD: readonly (readonly [number, number])[] = [];

// The bonus schedule, as decisions rather than magic numbers: a
// boundary (the title's start, or after a separator) is worth more
// than a mid-word hit because it reads as the word they meant, and
// a continuation is worth more than a jump because it reads as the
// word they typed.
const BOUNDARY_BONUS = 4;
const RUN_BONUS = 2;

const isBoundary = (title: string, at: number): boolean => {
  if (at === 0) {
    return true;
  }
  const previous = title[at - 1] ?? "";
  return /[\s/._-]/u.test(previous);
};

const collapseRuns = (
  positions: readonly number[]
): readonly (readonly [number, number])[] => {
  if (positions.length === 0) {
    return EMPTY_BOLD;
  }
  const spans: (readonly [number, number])[] = [];
  let start = positions[0] ?? 0;
  let end = start + 1;
  for (let at = 1; at < positions.length; at += 1) {
    const position = positions[at] ?? 0;
    if (position === end) {
      end += 1;
    } else {
      spans.push([start, end]);
      start = position;
      end = position + 1;
    }
  }
  spans.push([start, end]);
  return spans;
};

// Score one text against a query: every query character must appear
// in order (a subsequence), and the score rewards boundaries and
// continuations. Case folds once, on both sides, so the search is
// predictable: what the person typed is what matches. The consumed
// positions come back for the bold spans.
const scoreText = (
  text: string,
  query: string
):
  | {
      readonly bold: readonly (readonly [number, number])[];
      readonly positions: readonly number[];
      readonly score: number;
    }
  | undefined => {
  if (query === "") {
    return { bold: EMPTY_BOLD, positions: [], score: 0 };
  }
  const foldedText = text.toLowerCase();
  const foldedQuery = query.toLowerCase();
  const positions: number[] = [];
  let score = 0;
  let textAt = 0;
  for (let queryAt = 0; queryAt < foldedQuery.length; queryAt += 1) {
    const wanted = foldedQuery[queryAt];
    let foundAt = -1;
    for (let at = textAt; at < foldedText.length; at += 1) {
      if (foldedText[at] === wanted) {
        foundAt = at;
        break;
      }
    }
    if (foundAt === -1) {
      return undefined;
    }
    score += 1;
    if (isBoundary(text, foundAt)) {
      score += BOUNDARY_BONUS;
    }
    if (queryAt > 0 && foundAt === textAt) {
      score += RUN_BONUS;
    }
    positions.push(foundAt);
    textAt = foundAt + 1;
  }
  return { bold: collapseRuns(positions), positions, score };
};

// The keywords: a query matches them at half weight — they find the
// command, but the title's own match outranks them.
const KEYWORD_WEIGHT = 0.5;

// Search the index: subsequence per command over title then
// keywords, the best score wins, absent scores are absent results.
// The caller's order breaks ties — stability is the caller's.
export const searchCommands = (
  commands: readonly PaletteCommand[],
  query: string
): readonly PaletteMatch[] => {
  if (query === "") {
    return commands.map((command) => ({
      bold: EMPTY_BOLD,
      command,
      score: 0,
    }));
  }
  const matches: PaletteMatch[] = [];
  for (const command of commands) {
    const titleMatch = scoreText(command.title, query);
    // Keywords: the best score among them, in a plain loop — the
    // title wins outright when it matches at all.
    let keywordScore: number | undefined;
    if (titleMatch === undefined) {
      for (const keyword of command.keywords ?? []) {
        const scored = scoreText(keyword, query);
        if (scored !== undefined) {
          keywordScore =
            keywordScore === undefined
              ? scored.score
              : Math.max(keywordScore, scored.score);
        }
      }
    }
    const raw = titleMatch === undefined ? keywordScore : titleMatch.score;
    if (raw === undefined) {
      continue;
    }
    matches.push({
      bold: titleMatch === undefined ? EMPTY_BOLD : titleMatch.bold,
      command,
      score: titleMatch === undefined ? raw * KEYWORD_WEIGHT : raw,
    });
  }
  return matches;
};

// The opening order: the caller's recents first, by their own
// recency (newest first), then the index's order — the palette's
// empty state is what the person did last, not the alphabet's.
export const orderForOpening = (
  commands: readonly PaletteCommand[],
  recent: readonly string[]
): readonly PaletteCommand[] => {
  const byId = new Map(commands.map((command) => [command.id, command]));
  const recents: PaletteCommand[] = [];
  for (const id of recent.toReversed()) {
    const command = byId.get(id);
    if (command !== undefined) {
      recents.push(command);
    }
  }
  // The recents are ids: the exclusion set is the ids themselves.
  const recentIds = new Set(recent);
  return [
    ...recents,
    ...commands.filter((command) => !recentIds.has(command.id)),
  ];
};
