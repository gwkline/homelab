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
const listMarker =
  /^(?<indent>[ \t]*)(?:[-*+]|(?<number>\d{1,9})\.)[ \t]+(?<text>.*)$/u;
const quote = /^\s{0,3}>\s?(?<text>.*)$/u;

const listItem = (line: string) => {
  const match = listMarker.exec(line)?.groups;
  if (match === undefined) {
    return null;
  }
  return {
    indent: (match.indent ?? "").replaceAll("\t", "    ").length,
    number: match.number === undefined ? null : Number(match.number),
    text: match.text ?? "",
  };
};

const rootListItem = (line: string) => {
  const item = listItem(line);
  return item !== null && item.indent <= 3 ? item : null;
};

const startsBlock = (line: string) =>
  rootListItem(line) !== null ||
  [fence, heading, quote].some((pattern) => pattern.test(line));

const readQuote = (lines: readonly string[], start: number) => {
  const quotes: string[] = [];
  let end = start;
  while (end < lines.length) {
    const text = quote.exec(lines[end] ?? "")?.groups?.text;
    if (text === undefined) {
      break;
    }
    quotes.push(text);
    end += 1;
  }
  return { end, text: quotes.join(" ") };
};

const skipBlankLines = (lines: readonly string[], start: number) => {
  let end = start;
  while (end < lines.length && (lines[end] ?? "").trim() === "") {
    end += 1;
  }
  return end;
};

const readList = <M>(
  h: Html.H<M>,
  lines: readonly string[],
  start: number,
  first: NonNullable<ReturnType<typeof listItem>>
): { end: number; node: View.Content<M> } => {
  const items: View.Content<M>[] = [];
  const ordered = first.number !== null;
  let end = start;
  let item: ReturnType<typeof listItem> = first;
  while (
    item !== null &&
    item.indent === first.indent &&
    (item.number !== null) === ordered
  ) {
    const label = inline(h, item.text);
    const nested: View.Content<M>[] = [];
    end = skipBlankLines(lines, end + 1);
    item = listItem(lines[end] ?? "");
    while (item !== null && item.indent > first.indent) {
      const list = readList(h, lines, end, item);
      nested.push(list.node);
      ({ end } = list);
      item = listItem(lines[end] ?? "");
    }
    items.push(h.li.children(label, nested));
  }
  const node =
    first.number === null
      ? h.ul.children(items)
      : h.ol
          .attrs({
            start: first.number === 1 ? undefined : String(first.number),
          })
          .children(items);
  return { end, node };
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
    const item = rootListItem(line);
    if (item !== null) {
      const { end, node } = readList(h, lines, index, item);
      blocks.push(node);
      index = end;
      continue;
    }
    if (quote.test(line)) {
      const { end, text: quoted } = readQuote(lines, index);
      blocks.push(h.blockquote.children(h.p.children(inline(h, quoted))));
      index = end;
      continue;
    }
    const paragraph = readParagraph(lines, index);
    blocks.push(h.p.children(inline(h, paragraph.text)));
    index = paragraph.end;
  }
  return blocks;
};
