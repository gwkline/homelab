import { Schema } from "effect";

// The atomic pieces the chunker lays out before grouping them. A heading
// opens a chunk, a fence stands alone, a code line never splits, and prose
// is a run of non-blank lines under the current heading path.
export const SegmentKindSchema = Schema.Literals([
  "fence",
  "heading",
  "line",
  "prose",
]);
export type SegmentKind = typeof SegmentKindSchema.Type;

export interface Segment {
  end: number;
  headingPath: string;
  kind: SegmentKind;
  start: number;
}

export interface Line {
  end: number;
  start: number;
  text: string;
}

const ATX_HEADING = /^ {0,3}(?<hashes>#{1,6})[ \t]+(?<text>.*?)[ \t]*$/u;
const TRAILING_HASHES = /[ \t]+#+[ \t]*$/u;
const FENCE_LINE = /^ {0,3}(?<marker>`{3,}|~{3,})/u;
const FENCE_CLOSE = /^ {0,3}(?<marker>`{3,}|~{3,})[ \t]*$/u;

export const scanLines = (content: string): Line[] => {
  const lines: Line[] = [];
  let start = 0;
  for (;;) {
    const newline = content.indexOf("\n", start);
    const end = newline === -1 ? content.length : newline;
    lines.push({ end, start, text: content.slice(start, end) });
    if (newline === -1) {
      break;
    }
    start = newline + 1;
  }
  return lines;
};

const headingOf = (line: string): { level: number; text: string } | null => {
  const match = ATX_HEADING.exec(line);
  if (match === null) {
    return null;
  }
  const text = (match.groups?.text ?? "").replace(TRAILING_HASHES, "").trim();
  if (text.length === 0) {
    return null;
  }
  return { level: (match.groups?.hashes ?? "").length, text };
};

/** First ATX heading outside a fence; used as the document title when present. */
export const firstMarkdownHeading = (content: string): string | null => {
  const lines = scanLines(content);
  let fence: string | null = null;
  for (const line of lines) {
    const fenceMatch = FENCE_LINE.exec(line.text);
    if (fence !== null) {
      if (
        fenceMatch !== null &&
        (fenceMatch.groups?.marker ?? "").startsWith(fence)
      ) {
        fence = null;
      }
      continue;
    }
    if (fenceMatch !== null) {
      fence = fenceMatch.groups?.marker ?? "`";
      continue;
    }
    const heading = headingOf(line.text);
    if (heading !== null) {
      return heading.text;
    }
  }
  return null;
};

const isBlank = (line: string): boolean => line.trim().length === 0;

/** An unclosed fence runs to EOF as one atomic segment. */
export const segmentMarkdown = (content: string, lines: Line[]): Segment[] => {
  const segments: Segment[] = [];
  const headings: string[] = [];
  const headingPath = (): string =>
    headings.filter((heading) => heading !== "").join(" > ");
  let paragraph: Segment | null = null;
  let fence: { char: string; start: number } | null = null;
  const flush = (): void => {
    if (paragraph !== null) {
      segments.push(paragraph);
      paragraph = null;
    }
  };
  for (const line of lines) {
    if (fence !== null) {
      const close = FENCE_CLOSE.exec(line.text);
      if (close !== null && close.groups?.marker?.[0] === fence.char) {
        segments.push({
          end: line.end,
          headingPath: headingPath(),
          kind: "fence",
          start: fence.start,
        });
        fence = null;
      }
      continue;
    }
    const heading = headingOf(line.text);
    if (heading !== null) {
      flush();
      headings.length = heading.level - 1;
      headings[heading.level - 1] = heading.text;
      segments.push({
        end: line.end,
        headingPath: headingPath(),
        kind: "heading",
        start: line.start,
      });
      continue;
    }
    const open = FENCE_LINE.exec(line.text);
    if (open !== null) {
      flush();
      fence = { char: open.groups?.marker?.[0] ?? "`", start: line.start };
      continue;
    }
    if (isBlank(line.text)) {
      flush();
      continue;
    }
    if (paragraph === null) {
      paragraph = {
        end: line.end,
        headingPath: headingPath(),
        kind: "prose",
        start: line.start,
      };
    } else {
      paragraph.end = line.end;
    }
  }
  flush();
  if (fence !== null) {
    segments.push({
      end: content.length,
      headingPath: headingPath(),
      kind: "fence",
      start: fence.start,
    });
  }
  return segments;
};

export const segmentText = (lines: Line[]): Segment[] => {
  const segments: Segment[] = [];
  let paragraph: Segment | null = null;
  const flush = (): void => {
    if (paragraph !== null) {
      segments.push(paragraph);
      paragraph = null;
    }
  };
  for (const line of lines) {
    if (isBlank(line.text)) {
      flush();
      continue;
    }
    if (paragraph === null) {
      paragraph = {
        end: line.end,
        headingPath: "",
        kind: "prose",
        start: line.start,
      };
    } else {
      paragraph.end = line.end;
    }
  }
  flush();
  return segments;
};

const sentenceBreakBefore = (
  content: string,
  start: number,
  end: number
): number => {
  for (let index = end - 1; index > start; index -= 1) {
    const char = content[index];
    const next = content[index + 1] ?? "";
    if ((char === "." || char === "!" || char === "?") && /\s/u.test(next)) {
      return index + 1;
    }
  }
  return -1;
};

/** Prefers line breaks, then sentence breaks (prose only), then a hard cut. */
export const splitOversized = (
  content: string,
  segment: Segment,
  maxChars: number
): Segment[] => {
  const pieces: Segment[] = [];
  let { start } = segment;
  for (;;) {
    const limit = start + maxChars;
    const windowEnd = limit < segment.end ? limit : segment.end;
    if (windowEnd >= segment.end) {
      pieces.push({ ...segment, start });
      break;
    }
    const newline = content.lastIndexOf("\n", windowEnd - 1);
    let cut = newline > start ? newline : -1;
    if (cut === -1 && segment.kind === "prose") {
      cut = sentenceBreakBefore(content, start, windowEnd);
    }
    if (cut <= start) {
      cut = windowEnd;
    }
    pieces.push({
      end: cut,
      headingPath: segment.headingPath,
      kind: segment.kind,
      start,
    });
    start = content[cut] === "\n" ? cut + 1 : cut;
  }
  return pieces;
};

/** A heading opens a new chunk and a fence always stands alone. */
export const assembleChunks = (
  segments: Segment[],
  maxChars: number
): Segment[] => {
  const chunks: Segment[] = [];
  let current: Segment | null = null;
  const flush = (): void => {
    if (current !== null) {
      chunks.push(current);
      current = null;
    }
  };
  for (const segment of segments) {
    const opensNewChunk =
      segment.kind === "heading" || segment.kind === "fence";
    if (opensNewChunk && current !== null) {
      flush();
    }
    if (current === null) {
      current = { ...segment };
    } else if (segment.end - current.start > maxChars) {
      flush();
      current = { ...segment };
    } else {
      current.end = segment.end;
    }
    if (segment.kind === "fence") {
      flush();
    }
  }
  flush();
  return chunks;
};
