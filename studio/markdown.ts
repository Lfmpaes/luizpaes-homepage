// Zero-dependency, deterministic Markdown -> HTML converter.
// Raw HTML is never passed through: every piece of source text is escaped.

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(str: string): string {
  return str.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]!);
}

export function slugify(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// ---------------------------------------------------------------------------
// Inline
// ---------------------------------------------------------------------------

const PUNCTUATION = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;

/** Returns a URL that is safe to put in href/src, or null when it must be dropped. */
function safeUrl(raw: string, schemes: string[]): string | null {
  // Browsers ignore control characters inside URLs, so remove them before checking the scheme.
  const url = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().replace(/\s/g, "%20");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  if (scheme && !schemes.includes(scheme)) return null;
  return url;
}

function runLength(src: string, at: number): number {
  let end = at;
  while (src[end] === src[at]) end++;
  return end - at;
}

/** End index (exclusive) of the code span opening at `at`, or -1 when it never closes. */
function codeSpanEnd(src: string, at: number): number {
  const size = runLength(src, at);
  let i = at + size;
  while ((i = src.indexOf("`", i)) !== -1) {
    const run = runLength(src, i);
    if (run === size) return i + run;
    i += run;
  }
  return -1;
}

/** Skips an escape or code span at `i`; returns `i` unchanged when there is none. */
function skipLiteral(src: string, i: number): number {
  if (src[i] === "\\") return Math.min(i + 2, src.length);
  if (src[i] === "`") {
    const end = codeSpanEnd(src, i);
    return end === -1 ? i + runLength(src, i) : end;
  }
  return i;
}

/** Index of the delimiter closing an emphasis span whose content starts at `from`, or -1. */
function findCloser(src: string, from: number, marker: string): number {
  const char = marker[0]!;
  let i = from;
  while (i < src.length) {
    const skipped = skipLiteral(src, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    if (src[i] !== char) {
      i++;
      continue;
    }
    const run = runLength(src, i);
    const fits = marker.length === 2 ? run >= 2 : run % 2 === 1;
    const at = i + run - marker.length;
    const wordAfter = char === "_" && WORD.test(src[i + run] ?? "");
    if (fits && at > from && !/\s/.test(src[i - 1] ?? " ") && !wordAfter) return at;
    i += run;
  }
  return -1;
}

interface LinkMatch {
  label: string;
  url: string;
  title: string;
  end: number;
}

/** Parses `[label](url "title")` with the opening bracket at `at`. */
function matchLink(src: string, at: number): LinkMatch | null {
  let depth = 0;
  let i = at;
  while (i < src.length) {
    const skipped = skipLiteral(src, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    if (src[i] === "[") depth++;
    else if (src[i] === "]" && --depth === 0) break;
    i++;
  }
  if (i >= src.length || src[i + 1] !== "(") return null;
  const label = src.slice(at + 1, i);

  i += 2;
  while (/\s/.test(src[i] ?? "")) i++;
  let url = "";
  if (src[i] === "<") {
    const close = src.indexOf(">", i);
    if (close === -1) return null;
    url = src.slice(i + 1, close);
    i = close + 1;
  } else {
    const start = i;
    let parens = 0;
    while (i < src.length && !/\s/.test(src[i]!)) {
      if (src[i] === "\\") i++;
      else if (src[i] === "(") parens++;
      else if (src[i] === ")" && parens-- === 0) break;
      i++;
    }
    url = src.slice(start, i);
  }

  const tail = /^(?:\s+(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'))?\s*\)/.exec(src.slice(i));
  if (!tail) return null;
  const unescape = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");
  return {
    label,
    url: unescape(url),
    title: unescape(tail[1] ?? tail[2] ?? ""),
    end: i + tail[0].length,
  };
}

function plainText(src: string): string {
  return renderInline(src, true)
    .replace(/<img [^>]*?alt="([^"]*)"[^>]*>/g, "$1")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:lt|gt|quot|#39|amp);/g, (entity) =>
      Object.keys(HTML_ESCAPES).find((char) => HTML_ESCAPES[char] === entity)!,
    );
}

function renderImage(match: LinkMatch): string | null {
  const src = safeUrl(match.url, ["http", "https"]);
  if (!src) return null;
  const title = match.title ? ` title="${escapeHtml(match.title)}"` : "";
  return `<img src="${escapeHtml(src)}" alt="${escapeHtml(plainText(match.label))}"${title} loading="lazy">`;
}

function renderAnchor(rawUrl: string, title: string, content: string): string {
  const url = safeUrl(rawUrl, ["http", "https", "mailto", "tel"]);
  if (url === null) return content;
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
  const external = /^(?:https?:|[\\/]{2})/i.test(url) ? ' target="_blank" rel="noopener noreferrer"' : "";
  return `<a href="${escapeHtml(url)}"${titleAttr}${external}>${content}</a>`;
}

function renderInline(src: string, insideLink = false): string {
  let out = "";
  let i = 0;

  while (i < src.length) {
    const char = src[i]!;
    const next = src[i + 1] ?? "";

    if (char === "\\") {
      if (next === "\n") {
        out += "<br>\n";
        i += 2;
        continue;
      }
      if (PUNCTUATION.test(next)) {
        out += escapeHtml(next);
        i += 2;
        continue;
      }
    }

    if (char === "`") {
      const end = codeSpanEnd(src, i);
      const size = runLength(src, i);
      if (end === -1) {
        out += src.slice(i, i + size);
        i += size;
        continue;
      }
      let code = src.slice(i + size, end - size).replace(/\n/g, " ");
      if (/^ .* $/.test(code) && code.trim()) code = code.slice(1, -1);
      out += `<code>${escapeHtml(code)}</code>`;
      i = end;
      continue;
    }

    if (char === "!" && next === "[") {
      const match = matchLink(src, i + 1);
      if (match) {
        out += renderImage(match) ?? escapeHtml(plainText(match.label));
        i = match.end;
        continue;
      }
    }

    if (char === "[") {
      const match = matchLink(src, i);
      if (match) {
        const content = renderInline(match.label, true);
        out += insideLink ? content : renderAnchor(match.url, match.title, content);
        i = match.end;
        continue;
      }
    }

    if (char === "<" && !insideLink) {
      const autolink = /^<(https?:\/\/[^\s<>]+)>/i.exec(src.slice(i));
      if (autolink) {
        out += renderAnchor(autolink[1]!, "", escapeHtml(autolink[1]!));
        i += autolink[0].length;
        continue;
      }
    }

    if (char === "*" || char === "_" || char === "~") {
      const run = runLength(src, i);
      const marker = run >= 2 ? char + char : char;
      const opens =
        !(char === "~" && run !== 2) &&
        /\S/.test(src[i + run] ?? "") &&
        !(char === "_" && WORD.test(src[i - 1] ?? ""));
      const close = opens ? findCloser(src, i + marker.length, marker) : -1;
      if (close !== -1) {
        const tag = char === "~" ? "del" : marker.length === 2 ? "strong" : "em";
        out += `<${tag}>${renderInline(src.slice(i + marker.length, close), insideLink)}</${tag}>`;
        i = close + marker.length;
        continue;
      }
      out += src.slice(i, i + run);
      i += run;
      continue;
    }

    if (char === " ") {
      const lineEnd = /^ +\n/.exec(src.slice(i, i + 80));
      if (lineEnd) {
        out += lineEnd[0].length > 2 ? "<br>\n" : "\n";
        i += lineEnd[0].length;
        continue;
      }
    }

    out += escapeHtml(char);
    i++;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>/;
const LIST_ITEM = /^( {0,3})([-*+]|(\d{1,9})[.)])(?:(\s+)(.*))?$/;
const TABLE_DELIMITER = /^ {0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

interface Block {
  html: string;
  /** Inline HTML of a paragraph, so tight lists can drop the <p>. */
  text?: string;
  blankBefore: boolean;
}

const isBlank = (line: string) => line.trim() === "";

/** Expands leading tabs only, leaving tabs inside code and text alone. */
function expandIndent(line: string): string {
  const lead = /^[ \t]*/.exec(line)![0];
  if (!lead.includes("\t")) return line;
  let width = 0;
  for (const char of lead) width += char === "\t" ? 4 - (width % 4) : 1;
  return " ".repeat(width) + line.slice(lead.length);
}

const indentOf = (line: string) => /^ */.exec(expandIndent(line))![0].length;

/** Removes up to `columns` of indentation, keeping tabs when nothing is stripped. */
function dedent(line: string, columns: number): string {
  if (columns === 0) return line;
  const expanded = expandIndent(line);
  return expanded.slice(Math.min(columns, indentOf(line)));
}

function standaloneImage(line: string): string | null {
  const src = line.trim();
  if (!src.startsWith("![")) return null;
  const match = matchLink(src, 1);
  if (!match || match.end !== src.length) return null;
  const image = renderImage(match);
  if (!image) return null;
  const caption = match.label.trim() ? `<figcaption>${renderInline(match.label)}</figcaption>` : "";
  return `<figure>${image}${caption}</figure>`;
}

function splitRow(line: string): string[] {
  const cells = line.trim().replace(/^\|/, "").split(/(?<!\\)\|/);
  if (cells.length > 1 && isBlank(cells.at(-1)!)) cells.pop();
  return cells.map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

function isTableStart(line: string, next: string | undefined): boolean {
  return (
    line.includes("|") &&
    next !== undefined &&
    next.includes("|") &&
    TABLE_DELIMITER.test(next) &&
    splitRow(line).length === splitRow(next).length
  );
}

/** Whether `line` ends the paragraph above it. */
function interruptsParagraph(line: string, next: string | undefined): boolean {
  const item = LIST_ITEM.exec(line);
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    // "2026. Something" in the middle of a sentence is not a list.
    (item !== null && !!item[5] && (item[3] === undefined || Number(item[3]) === 1)) ||
    isTableStart(line, next) ||
    standaloneImage(line) !== null
  );
}

class BlockParser {
  // IDs the page template already uses.
  private usedIds = new Set(["main", "post-title"]);

  render(lines: string[]): string {
    return this.parse(lines).map((block) => block.html).join("\n");
  }

  private headingId(text: string): string {
    const base = slugify(text) || "section";
    let id = base;
    for (let n = 2; this.usedIds.has(id); n++) id = `${base}-${n}`;
    this.usedIds.add(id);
    return id;
  }

  private parse(source: string[]): Block[] {
    const blocks: Block[] = [];
    let i = 0;
    let blankBefore = false;
    const push = (html: string, text?: string) => {
      blocks.push({ html, text, blankBefore });
      blankBefore = false;
    };

    while (i < source.length) {
      const line = expandIndent(source[i]!);

      if (isBlank(line)) {
        blankBefore = true;
        i++;
        continue;
      }

      const fence = FENCE.exec(line);
      if (fence) {
        const indent = indentOf(line);
        const close = new RegExp(`^ {0,3}${fence[1]![0]}{${fence[1]!.length},}\\s*$`);
        const code: string[] = [];
        i++;
        while (i < source.length && !close.test(source[i]!)) code.push(dedent(source[i++]!, indent));
        i++;
        const lang = fence[2]!.trim().split(/\s+/)[0];
        const label = lang ? `<div class="code-lang">${escapeHtml(lang)}</div>` : "";
        push(`<div class="code-block">${label}<pre><code>${escapeHtml(code.join("\n"))}</code></pre></div>`);
        continue;
      }

      const heading = HEADING.exec(line);
      if (heading) {
        // The post title is the page's only h1.
        const level = Math.min(Math.max(heading[1]!.length, 2), 4);
        const text = heading[2]!;
        push(`<h${level} id="${this.headingId(plainText(text))}">${renderInline(text)}</h${level}>`);
        i++;
        continue;
      }

      if (RULE.test(line)) {
        push("<hr>");
        i++;
        continue;
      }

      if (QUOTE.test(line)) {
        const quoted: string[] = [];
        while (i < source.length && !isBlank(source[i]!)) {
          const current = expandIndent(source[i]!);
          if (QUOTE.test(current)) quoted.push(current.replace(/^ {0,3}> ?/, ""));
          else if (interruptsParagraph(current, source[i + 1])) break;
          else quoted.push(current);
          i++;
        }
        push(`<blockquote>\n${this.render(quoted)}\n</blockquote>`);
        continue;
      }

      if (LIST_ITEM.test(line)) {
        const list = this.parseList(source, i);
        push(list.html);
        i = list.end;
        continue;
      }

      if (isTableStart(line, source[i + 1])) {
        const rows: string[] = [];
        const start = i;
        i += 2;
        while (
          i < source.length &&
          !isBlank(source[i]!) &&
          !interruptsParagraph(expandIndent(source[i]!), undefined)
        ) {
          rows.push(source[i++]!);
        }
        push(renderTable(line, source[start + 1]!, rows));
        continue;
      }

      const figure = standaloneImage(line);
      if (figure) {
        push(figure);
        i++;
        continue;
      }

      const paragraph = [line.trimStart()];
      i++;
      while (i < source.length && !isBlank(source[i]!)) {
        const current = expandIndent(source[i]!);
        if (interruptsParagraph(current, source[i + 1])) break;
        paragraph.push(current.trimStart());
        i++;
      }
      const text = renderInline(paragraph.join("\n").trimEnd());
      push(`<p>${text}</p>`, text);
    }

    return blocks;
  }

  private parseList(source: string[], start: number): { html: string; end: number } {
    const first = LIST_ITEM.exec(expandIndent(source[start]!))!;
    const kind = first[3] === undefined ? first[2]! : first[2]!.slice(-1);
    const items: Block[][] = [];
    let loose = false;
    let i = start;

    while (i < source.length) {
      const line = expandIndent(source[i]!);
      const marker = LIST_ITEM.exec(line);
      const markerKind = marker && (marker[3] === undefined ? marker[2]! : marker[2]!.slice(-1));
      if (!marker || markerKind !== kind || RULE.test(line)) break;

      const base = marker[1]!.length;
      const gap = marker[4]?.length ?? 1;
      const offset = base + marker[2]!.length + (gap > 4 ? 1 : gap);
      const lines = [marker[5] ?? ""];
      // Two spaces are enough to nest, even under "1."; the first nested line sets the indent.
      let strip = 0;
      let sawBlank = false;
      i++;

      while (i < source.length) {
        const current = source[i]!;
        if (isBlank(current)) {
          sawBlank = true;
          lines.push("");
          i++;
          continue;
        }
        const indent = indentOf(current);
        if (indent >= base + 2) {
          strip ||= Math.min(indent, offset);
          lines.push(dedent(current, strip));
        } else if (
          !sawBlank &&
          !LIST_ITEM.test(expandIndent(current)) &&
          !interruptsParagraph(expandIndent(current), source[i + 1])
        ) {
          lines.push(current);
        } else {
          break;
        }
        sawBlank = false;
        i++;
      }

      const blocks = this.parse(lines);
      items.push(blocks);
      const following = i < source.length ? LIST_ITEM.exec(expandIndent(source[i]!)) : null;
      const followingKind = following && (following[3] === undefined ? following[2]! : following[2]!.slice(-1));
      if (blocks.slice(1).some((block) => block.blankBefore) || (sawBlank && followingKind === kind)) {
        loose = true;
      }
    }

    const body = items
      .map((blocks) => {
        const html = blocks.map((block) => (loose ? block.html : (block.text ?? block.html))).join("\n");
        return `<li>${html}</li>`;
      })
      .join("\n");
    const tag = first[3] === undefined ? "ul" : "ol";
    const from = first[3] !== undefined && Number(first[3]) !== 1 ? ` start="${Number(first[3])}"` : "";
    return { html: `<${tag}${from}>\n${body}\n</${tag}>`, end: i };
  }
}

function renderTable(header: string, delimiter: string, rows: string[]): string {
  const align = splitRow(delimiter).map((cell) => {
    if (cell.startsWith(":") && cell.endsWith(":")) return ' style="text-align:center"';
    return cell.endsWith(":") ? ' style="text-align:right"' : "";
  });
  const headings = splitRow(header)
    .map((cell, n) => `<th scope="col"${align[n]}>${renderInline(cell)}</th>`)
    .join("");
  const body = rows
    .map((row) => {
      const cells = splitRow(row);
      return `<tr>${align.map((attr, n) => `<td${attr}>${renderInline(cells[n] ?? "")}</td>`).join("")}</tr>`;
    })
    .join("\n");
  const tbody = body ? `\n<tbody>\n${body}\n</tbody>` : "";
  return `<div class="table-wrap"><table>\n<thead>\n<tr>${headings}</tr>\n</thead>${tbody}\n</table></div>`;
}

export function renderMarkdownToHtml(markdown: string): string {
  const source = markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\u0000/g, "\uFFFD");
  return new BlockParser().render(source.split("\n"));
}
