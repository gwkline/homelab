// SKILL.md carries YAML frontmatter native harnesses read; cursor and codex
// need the body with the frontmatter removed and the description copied out.
const FENCE = /^---[ \t\r]*$/u;

export const stripFrontmatter = (text: string): string => {
  const lines = text.split("\n");
  if (!FENCE.test(lines[0] ?? "")) {
    return text;
  }
  let index = 1;
  while (index < lines.length && !FENCE.test(lines[index] ?? "")) {
    index += 1;
  }
  if (index >= lines.length) {
    return "";
  }
  const body = lines.slice(index + 1).join("\n");
  return body === "" || body.endsWith("\n") ? body : `${body}\n`;
};

// The shell tool read only a frontmatter line that began with the field
// name; a nested or indented match was ignored. Keeping that rule avoids
// picking a description from an unrelated block.
export const frontmatterField = (text: string, field: string): string => {
  const lines = text.split("\n");
  if (!FENCE.test(lines[0] ?? "")) {
    return "";
  }
  for (const line of lines.slice(1)) {
    if (FENCE.test(line)) {
      return "";
    }
    if (line.startsWith(`${field}:`)) {
      return line.slice(field.length + 1).replace(/^[ \t]*/u, "");
    }
  }
  return "";
};
