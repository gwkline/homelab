import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { httpUrl } from "./source-url.ts";

const inlinePattern =
  /(?<code>`[^`\n]+`)|\[(?<label>[^\]\n]+)\]\((?<url>[^\s)]+)\)|\*\*(?<bold>[^*\n]+)\*\*|\*(?<italic>[^*\n]+)\*/gu;

const inline = <M>(h: Html.H<M>, text: string): View.Children<M, never> => {
  const children: (string | View.Content<M>)[] = [];
  let end = 0;
  for (const match of text.matchAll(inlinePattern)) {
    const { code, label, url, bold, italic } = match.groups ?? {};
    children.push(text.slice(end, match.index));
    if (code !== undefined) {
      children.push(h.code.children(code.slice(1, -1)));
    } else if (label !== undefined && url !== undefined) {
      const href = httpUrl(url)?.href;
      children.push(
        href === undefined
          ? match[0]
          : h.a
              .attrs({ href, rel: "noreferrer", target: "_blank" })
              .children(label)
      );
    } else if (bold !== undefined) {
      children.push(h.strong.children(bold));
    } else if (italic !== undefined) {
      children.push(h.em.children(italic));
    }
    end = match.index + match[0].length;
  }
  children.push(text.slice(end));
  return children;
};

const fence = /^\s{0,3}(?<marker>`{3,}(?!.*`)|~{3,})(?<info>.*)$/u;
const heading = /^\s{0,3}(?<marker>#{1,6})\s+(?<text>.*)$/u;
const unordered = /^\s{0,3}[-*]\s+(?<text>.*)$/u;
const ordered = /^\s{0,3}(?<number>\d{1,9})\.\s+(?<text>.*)$/u;
const quote = /^\s{0,3}>\s?(?<text>.*)$/u;

const startsBlock = (line: string) =>
  [fence, heading, unordered, ordered, quote].some((pattern) =>
    pattern.test(line)
  );

const readBlock = (
  lines: readonly string[],
  start: number,
  pattern: RegExp
) => {
  const matches: Record<string, string>[] = [];
  for (let index = start; index < lines.length; index += 1) {
    const match = pattern.exec(lines[index] ?? "")?.groups;
    if (match === undefined) {
      break;
    }
    matches.push(match);
  }
  return matches;
};

const readFence = (
  lines: readonly string[],
  start: number,
  opening: string
) => {
  const code: string[] = [];
  let end = start + 1;
  while (end < lines.length) {
    const content = lines[end] ?? "";
    end += 1;
    const closing = fence.exec(content)?.groups;
    if (
      (closing?.marker ?? "").startsWith(opening) &&
      closing?.info?.trim() === ""
    ) {
      break;
    }
    code.push(content);
  }
  return { code: code.join("\n"), end };
};

const readParagraph = (lines: readonly string[], start: number) => {
  const paragraph = [(lines[start] ?? "").trim()];
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end] ?? "";
    if (line.trim() === "" || startsBlock(line)) {
      break;
    }
    paragraph.push(line.trim());
    end += 1;
  }
  return { end, text: paragraph.join(" ") };
};

export const renderMarkdown = <M>(
  h: Html.H<M>,
  text: string
): View.Children<M, never> => {
  const lines = text.split(/\r\n?|\n/u);
  const blocks: View.Content<M>[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === "") {
      index += 1;
      continue;
    }
    const opening = fence.exec(line)?.groups?.marker;
    if (opening !== undefined) {
      const { code, end } = readFence(lines, index, opening);
      blocks.push(h.pre.children(h.code.children(code)));
      index = end;
      continue;
    }
    const section = heading.exec(line)?.groups;
    if (section?.marker !== undefined) {
      const tag = [h.h3, h.h4, h.h5][section.marker.length - 1] ?? h.h6;
      blocks.push(tag.children(inline(h, section.text ?? "")));
      index += 1;
      continue;
    }
    if (unordered.test(line)) {
      const matches = readBlock(lines, index, unordered);
      blocks.push(
        h.ul.children(
          matches.map((match) => h.li.children(inline(h, match.text ?? "")))
        )
      );
      index += matches.length;
      continue;
    }
    if (ordered.test(line)) {
      const matches = readBlock(lines, index, ordered);
      const start = Number(matches[0]?.number);
      blocks.push(
        h.ol
          .attrs({ start: start === 1 ? undefined : String(start) })
          .children(
            matches.map((match) => h.li.children(inline(h, match.text ?? "")))
          )
      );
      index += matches.length;
      continue;
    }
    if (quote.test(line)) {
      const matches = readBlock(lines, index, quote);
      blocks.push(
        h.blockquote.children(
          h.p.children(inline(h, matches.map((match) => match.text).join(" ")))
        )
      );
      index += matches.length;
      continue;
    }
    const paragraph = readParagraph(lines, index);
    blocks.push(h.p.children(inline(h, paragraph.text)));
    index = paragraph.end;
  }
  return blocks;
};
