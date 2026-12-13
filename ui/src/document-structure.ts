/**
 * Shared Markdown structure parsing: code blocks, headings, links, tables,
 * and the document structure exposed to the MCP bridge.
 */

/** True if `pos` is inside a fenced code block or an inline code span. */
export function isPositionInCode(doc: string, pos: number): boolean {
  const lines = doc.slice(0, pos).split("\n");
  const last = lines.length - 1;
  if (isInCodeBlock(last, findCodeBlockRanges(lines))) return true;
  // Inside inline code? Count backticks before `pos` on the current line
  return (lines[last].split("`").length - 1) % 2 === 1;
}

export interface Heading {
  level: number;
  text: string;
  line: number; // 1-based
}

export interface Link {
  text: string;
  target: string;
  line: number; // 1-based
  type: "external" | "internal" | "other";
  valid?: boolean; // only set for internal links
}

export interface TableInfo {
  startLine: number; // 1-based
  endLine: number; // 1-based
  columns: number;
  hasSeparator: boolean;
  columnMismatch: boolean;
}

export interface FrontmatterInfo {
  raw: string;
  parsed: Record<string, string> | null;
  valid: boolean;
  startLine: number; // 1-based
  endLine: number; // 1-based
}

export interface ListBlock {
  startLine: number; // 1-based
  endLine: number; // 1-based
  items: { line: number; indent: number; marker: string }[];
}

export interface DocumentStats {
  wordCount: number;
  headingCount: number;
  linkCount: number;
  codeBlockCount: number;
  tableCount: number;
}

export interface DocumentStructure {
  headings: Heading[];
  links: Link[];
  tables: TableInfo[];
  lists: ListBlock[];
  frontmatter: FrontmatterInfo | null;
  stats: DocumentStats;
  codeRanges: [number, number][];
}

/** Check if a line is valid simple YAML (key: value, list item, comment, or empty). */
export function isValidYamlLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === "") return true;
  if (trimmed.startsWith("#")) return true;
  if (trimmed.startsWith("- ")) return true;
  if (/^[\w.-]+\s*:/.test(trimmed)) return true;
  return false;
}

/** Generate a GitHub-style anchor from heading text. */
function headingToAnchor(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-");
}

export type Align = "left" | "right" | "center" | "none";

/** True for a separator-row cell such as `---`, `:--`, or `:-:`. */
export function isSeparatorCell(cell: string): boolean {
  return /^:?-+:?$/.test(cell.trim());
}

/** Extract alignment from a separator cell (e.g. `:---:` → "center"). */
export function cellAlignment(cell: string): Align {
  const t = cell.trim();
  const left = t.startsWith(":");
  const right = t.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return "none";
}

/** Build a separator cell with proper alignment markers for a given width. */
export function formatSepCell(align: Align, width: number): string {
  switch (align) {
    case "left":
      return ":" + "-".repeat(width - 1);
    case "right":
      return "-".repeat(width - 1) + ":";
    case "center":
      return ":" + "-".repeat(width - 2) + ":";
    default:
      return "-".repeat(width);
  }
}

/** Split a table row on unescaped `|` outside of inline code spans. */
export function splitTableCells(line: string): string[] {
  // Strip leading/trailing pipes
  let s = line.replace(/^\s*\|/, "").replace(/\|\s*$/, "");

  const cells: string[] = [];
  let current = "";
  let i = 0;

  while (i < s.length) {
    const ch = s[i];

    // Handle code spans with variable-length backtick delimiters (CommonMark spec)
    if (ch === "`") {
      let tickLen = 0;
      while (i + tickLen < s.length && s[i + tickLen] === "`") tickLen++;
      current += s.slice(i, i + tickLen);
      i += tickLen;
      // Scan for matching closing delimiter of the same length
      let closed = false;
      while (i < s.length) {
        if (s[i] === "`") {
          let closeLen = 0;
          while (i + closeLen < s.length && s[i + closeLen] === "`") closeLen++;
          current += s.slice(i, i + closeLen);
          i += closeLen;
          if (closeLen === tickLen) {
            closed = true;
            break;
          }
        } else {
          current += s[i];
          i++;
        }
      }
      if (!closed) continue; // unclosed code span — already consumed
    } else if (ch === "\\" && i + 1 < s.length && s[i + 1] === "|") {
      // Escaped pipe — keep as literal \|
      current += "\\|";
      i += 2;
    } else if (ch === "|") {
      cells.push(current.trim());
      current = "";
      i++;
    } else {
      current += ch;
      i++;
    }
  }
  cells.push(current.trim());
  return cells;
}

/** Identify fenced code block line ranges (0-based indices). */
export function findCodeBlockRanges(lines: string[]): [number, number][] {
  const ranges: [number, number][] = [];
  let i = 0;
  while (i < lines.length) {
    const fence = lines[i].trimStart().match(/^(`{3,}|~{3,})/)?.[1];
    if (fence) {
      const start = i;
      i++;
      while (i < lines.length && !isClosingFence(lines[i], fence)) i++;
      ranges.push([start, i]);
    }
    i++;
  }
  return ranges;
}

function isClosingFence(line: string, fence: string): boolean {
  const t = line.trim();
  return t.startsWith(fence) && /^(`+|~+)$/.test(t);
}

const INLINE_CODE_RE =
  /(?<!`)(`+)(?!`).+?(?<!`)\1(?!`)|\$\$.+?\$\$|\$(?!\d)[^\s$](?:[^$\n]*[^\s$])?\$/g;

/** Apply `fn` to a line with inline code and math spans hidden behind placeholders. */
export function mapOutsideInlineCode(line: string, fn: (s: string) => string): string {
  if (!/[`$]/.test(line) || line.includes("\uE000")) return fn(line);
  const spans: string[] = [];
  const masked = line.replace(INLINE_CODE_RE, (m) => {
    spans.push(m);
    return "\uE000";
  });
  let k = 0;
  return fn(masked).replace(/\uE000/g, () => spans[k++]);
}

export function isInCodeBlock(lineIdx: number, ranges: [number, number][]): boolean {
  // Binary search: ranges are sorted by start index
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [s, e] = ranges[mid];
    if (lineIdx < s) hi = mid - 1;
    else if (lineIdx > e) lo = mid + 1;
    else return true;
  }
  return false;
}

/** Parse all headings from lines. */
export function parseHeadings(lines: string[], codeRanges: [number, number][]): Heading[] {
  const headings: Heading[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (isInCodeBlock(i, codeRanges)) continue;
    const match = lines[i].match(/^(#{1,6})\s+(.*)/);
    if (match) {
      headings.push({ level: match[1].length, text: match[2], line: i + 1 });
    }
  }
  return headings;
}

/** Inline Markdown link `[text](target)`; global, so reset `lastIndex` before each line. */
export const LINK_PATTERN = /\[([^\]]*)\]\(([^)]*)\)/g;

/** Parse all links from lines. */
function parseLinks(lines: string[], codeRanges: [number, number][], anchors: Set<string>): Link[] {
  const links: Link[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (isInCodeBlock(i, codeRanges)) continue;

    let match;
    LINK_PATTERN.lastIndex = 0;
    while ((match = LINK_PATTERN.exec(lines[i])) !== null) {
      const target = match[2].trim();
      let type: Link["type"];
      let valid: boolean | undefined;

      if (target.startsWith("#")) {
        type = "internal";
        if (target.length > 1) {
          valid = anchors.has(target.slice(1));
        }
      } else if (/^https?:\/\//.test(target)) {
        type = "external";
      } else {
        type = "other";
      }

      links.push({ text: match[1], target, line: i + 1, type, valid });
    }
  }
  return links;
}

/** Parse tables from lines. */
function parseTables(lines: string[], codeRanges: [number, number][]): TableInfo[] {
  const tables: TableInfo[] = [];
  let i = 0;

  while (i < lines.length) {
    if (isInCodeBlock(i, codeRanges) || !lines[i].trim().startsWith("|")) {
      i++;
      continue;
    }

    const start = i;
    while (i < lines.length && lines[i].trim().startsWith("|")) i++;
    const tableLines = lines.slice(start, i);

    if (tableLines.length < 2) continue;

    const colCounts = tableLines.map((line) => splitTableCells(line).length);

    const headerCols = colCounts[0];
    const hasSeparator = splitTableCells(tableLines[1]).every(isSeparatorCell);

    const columnMismatch = colCounts.some((c) => c !== headerCols);

    tables.push({
      startLine: start + 1,
      endLine: start + tableLines.length,
      columns: headerCols,
      hasSeparator,
      columnMismatch,
    });
  }
  return tables;
}

/** Parse frontmatter from lines. */
/**
 * Replace a leading YAML frontmatter block with blank lines, so the preview
 * skips it while every later line keeps its line number (scroll sync).
 */
export function blankFrontmatter(source: string): string {
  if (!source.startsWith("---")) return source;
  const lines = source.split("\n");
  const fm = parseFrontmatter(lines);
  if (!fm) return source;
  return "\n".repeat(fm.endLine) + lines.slice(fm.endLine).join("\n");
}

export function parseFrontmatter(lines: string[]): FrontmatterInfo | null {
  if (lines.length === 0) return null;
  if (lines[0] !== "---") return null;

  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === "---") {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) return null;

  const fmLines = lines.slice(1, endIdx);
  const raw = fmLines.join("\n");

  // Simple YAML validation
  const valid = fmLines.every(isValidYamlLine);

  // Simple key-value parse for valid YAML
  let parsed: Record<string, string> | null = null;
  if (valid) {
    parsed = {};
    for (const line of fmLines) {
      const kv = line.match(/^([\w.-]+)\s*:\s*(.*)/);
      if (kv) parsed[kv[1]] = kv[2].trim();
    }
  }

  return { raw, parsed, valid, startLine: 1, endLine: endIdx + 1 };
}

/** Parse list blocks from lines. */
function parseLists(lines: string[], codeRanges: [number, number][]): ListBlock[] {
  const lists: ListBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    if (isInCodeBlock(i, codeRanges)) {
      i++;
      continue;
    }

    const match = lines[i].match(/^(\s*)([-*+]|\d+[.)]) /);
    if (!match) {
      i++;
      continue;
    }

    const items: ListBlock["items"] = [];
    const blockStart = i;

    while (i < lines.length && !isInCodeBlock(i, codeRanges)) {
      const itemMatch = lines[i].match(/^(\s*)([-*+]|\d+[.)]) /);
      if (itemMatch) {
        items.push({ line: i + 1, indent: itemMatch[1].length, marker: itemMatch[2] });
        i++;
      } else if (lines[i].trim() === "") {
        // Blank line might separate list items
        if (i + 1 < lines.length && /^\s*([-*+]|\d+[.)]) /.test(lines[i + 1])) {
          i++;
        } else {
          break;
        }
      } else if (/^\s+/.test(lines[i])) {
        // Continuation line (indented)
        i++;
      } else {
        break;
      }
    }

    if (items.length > 0) {
      lists.push({ startLine: blockStart + 1, endLine: i, items });
    }
  }
  return lists;
}

/** Count code blocks in lines. */
function countCodeBlocks(codeRanges: [number, number][]): number {
  return codeRanges.length;
}

let _cachedText: string | null = null;
let _cachedResult: DocumentStructure | null = null;

/** Full document structure parse (memoized by content). */
export function getDocumentStructure(text: string): DocumentStructure {
  if (text === _cachedText && _cachedResult) return _cachedResult;
  const lines = text.split("\n");
  const codeRanges = findCodeBlockRanges(lines);

  const headings = parseHeadings(lines, codeRanges);
  const anchors = new Set(headings.map((h) => headingToAnchor(h.text)));
  const links = parseLinks(lines, codeRanges, anchors);
  const tables = parseTables(lines, codeRanges);
  const lists = parseLists(lines, codeRanges);
  const frontmatter = parseFrontmatter(lines);

  const wordCount = text.match(/\S+/g)?.length ?? 0;

  const result: DocumentStructure = {
    headings,
    links,
    tables,
    lists,
    frontmatter,
    codeRanges,
    stats: {
      wordCount,
      headingCount: headings.length,
      linkCount: links.length,
      codeBlockCount: countCodeBlocks(codeRanges),
      tableCount: tables.length,
    },
  };
  _cachedText = text;
  _cachedResult = result;
  return result;
}
