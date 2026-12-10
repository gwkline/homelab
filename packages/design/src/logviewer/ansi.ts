// The ANSI SGR parser (DS-33): one pass over a log line, turning the
// escape sequences a real container writes (kubectl, kubelet, every
// OCI runtime) into typed spans, and dropping everything the console's
// palette has no honest colour for. Recognised: SGR colour and bold;
// anything else — cursor movement, erases, alternate screens — is
// stripped silently, because a log viewer that obeys them would not
// be showing the log.

// One parsed span: text as written, with the SGR state that was live
// when it was written.
interface AnsiSpan {
  readonly bold: boolean;
  readonly colour: AnsiColour | undefined;
  readonly text: string;
}

// The palette the console renders: the sixteen basic SGR colours, the
// only ones a terminal's default palette guarantees. Values are the
// SGR codes they come from.
// The palette's shape: the sixteen basic SGR colour codes the parser
// recognises, as the type the spans carry.
const ansiColours = [
  30, 31, 32, 33, 34, 35, 36, 37, 90, 91, 92, 93, 94, 95, 96, 97,
] as const;
type AnsiColour = (typeof ansiColours)[number];

const isColour = (code: number): code is AnsiColour =>
  (code >= 30 && code <= 37) || (code >= 90 && code <= 97);

const EMPTY_SPAN: Readonly<{ bold: boolean; colour: AnsiColour | undefined }> =
  { bold: false, colour: undefined };

// One CSI m-sequence: the codes between ESC[ and m, applied as the
// parser's new state. Zero resets; one is bold; 22 clears bold; the
// colour codes set the colour. Unrecognised codes leave the state be.
const applyCodes = (
  codes: readonly number[],
  state: Readonly<{ bold: boolean; colour: AnsiColour | undefined }>
): Readonly<{ bold: boolean; colour: AnsiColour | undefined }> => {
  const { bold: wasBold, colour: wasColour } = state;
  let bold = wasBold;
  let colour: AnsiColour | undefined = wasColour;
  for (const code of codes) {
    if (code === 0) {
      bold = false;
      colour = undefined;
    } else if (code === 1) {
      bold = true;
    } else if (code === 22) {
      bold = false;
    } else if (isColour(code)) {
      colour = code;
    }
  }
  return { bold, colour };
};

// Split one line into spans, SGR state carried across the whole line
// and reset at its end — a terminal does the same. Plain lines pass
// through as one span, untouched.
export const parseAnsiLine = (line: string): readonly AnsiSpan[] => {
  if (!line.includes("\u001B[")) {
    return [{ ...EMPTY_SPAN, text: line }];
  }
  const spans: AnsiSpan[] = [];
  let state: Readonly<{ bold: boolean; colour: AnsiColour | undefined }> =
    EMPTY_SPAN;
  let text = "";
  let index = 0;
  while (index < line.length) {
    const escapeAt = line.indexOf("\u001B[", index);
    if (escapeAt === -1) {
      text += line.slice(index);
      index = line.length;
      break;
    }
    text += line.slice(index, escapeAt);
    // A CSI sequence ends at its final byte — the ECMA-48 range, of
    // which m is one member. Scanning for m alone would swallow a
    // line's own text whenever a cursor or erase sequence appears
    // first, so the final byte is found honestly here.
    let end = -1;
    for (let at = escapeAt + 2; at < line.length; at += 1) {
      const code = line.codePointAt(at) ?? 0;
      if (code >= 0x40 && code <= 0x7e) {
        end = at;
        break;
      }
    }
    if (end === -1) {
      // An unterminated sequence is literal text: the writer was cut
      // mid-write, and the viewer shows exactly that cut.
      text += line.slice(escapeAt);
      index = line.length;
      break;
    }
    const final = line[end];
    const parameterText = line.slice(escapeAt + 2, end);
    if (text !== "") {
      spans.push({ ...state, text });
      text = "";
    }
    if (final === "m") {
      const codes =
        parameterText === "" ? [0] : parameterText.split(";").map(Number);
      if (codes.every((code) => Number.isFinite(code))) {
        state = applyCodes(codes, state);
      }
    }
    // Any other final byte — cursor movement, erases, whatever the
    // writer thought it was doing — is stripped, its text kept.
    index = end + 1;
  }
  if (text !== "") {
    spans.push({ ...state, text });
  }
  return spans;
};
