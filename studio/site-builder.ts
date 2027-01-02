// Static blog generator: content/posts/*.md -> {,pt/}blog/*.html, {,pt/}blog/feed.xml, sitemap.xml.
// Run with `bun run studio/site-builder.ts` and commit the generated files.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { escapeHtml, renderMarkdownToHtml, slugify } from "./markdown.ts";

export { renderMarkdownToHtml, slugify };

export interface LocalizedMeta {
  title: string;
  description: string;
}

export interface LocalizedContent extends LocalizedMeta {
  body: string; // Raw Markdown body
  readingTime: number; // Estimated minutes (>= 1)
}

export interface PostMeta {
  slug: string;
  date: string; // YYYY-MM-DD
  updated?: string; // YYYY-MM-DD (optional)
  tags: string[];
  status: "draft" | "published";
  en: LocalizedMeta;
  "pt-BR": LocalizedMeta;
}

export interface Post extends PostMeta {
  en: LocalizedContent;
  "pt-BR": LocalizedContent;
  filePath: string; // Absolute path to content/posts/<slug>.md
}

export interface PostInput {
  slug: string;
  date: string;
  updated?: string;
  tags: string[];
  status: "draft" | "published";
  en: { title: string; description: string; body: string };
  "pt-BR": { title: string; description: string; body: string };
}

export interface BuildResult {
  publishedCount: number;
  draftCount: number;
  generatedFiles: string[]; // Repo-relative paths written
  removedFiles: string[]; // Stale repo-relative blog/*.html and pt/blog/*.html paths deleted
}

const SITE_URL = "https://www.luizpaes.dev";
const AUTHOR = "Luiz Paes";
const OG_IMAGE = `${SITE_URL}/assets/img/og-image-v1.png`;
const BLOG_TITLE = `Blog | ${AUTHOR}`;

export type Locale = "en" | "pt-BR";

const LOCALES: Locale[] = ["en", "pt-BR"];

/** Interface text for each site language. */
const UI = {
  en: {
    base: "", // Prefix of every route in this language
    subtitle: "Notes on software, Linux, self-hosting, the tools I build, and whatever else is on my mind.",
    description: `${AUTHOR}’s blog — notes on software, Linux, self-hosting, the tools I build, and whatever else is on my mind.`,
    ogImageAlt: `${AUTHOR} — Software Developer, luizpaes.dev`,
    skip: "Skip to content",
    navLabel: "Primary navigation",
    home: "Home",
    projects: "Projects",
    contact: "Contact",
    language: "Language",
    noDate: "No date",
    minRead: "min read",
    updated: "Updated",
    draftPreview: "DRAFT PREVIEW",
    allPosts: "All posts",
    backToPosts: "Back to all posts",
    morePosts: "More posts",
    previous: "Previous",
    next: "Next",
    rssFeed: "RSS feed",
    empty: "No posts published yet.",
    seeProjects: "See projects",
  },
  "pt-BR": {
    base: "/pt",
    subtitle: "Notas sobre software, Linux, self-hosting, as ferramentas que construo e o que mais eu tiver pra falar.",
    description: `Blog de ${AUTHOR} — notas sobre software, Linux, self-hosting, as ferramentas que construo e o que mais eu tiver pra falar.`,
    ogImageAlt: `${AUTHOR} — Desenvolvedor de Software, luizpaes.dev`,
    skip: "Ir para o conteúdo",
    navLabel: "Navegação principal",
    home: "Início",
    projects: "Projetos",
    contact: "Contato",
    language: "Idioma",
    noDate: "Sem data",
    minRead: "min de leitura",
    updated: "Atualizado em",
    draftPreview: "Prévia de rascunho — ainda não publicado",
    allPosts: "Todos os posts",
    backToPosts: "Voltar para todos os posts",
    morePosts: "Mais posts",
    previous: "Anterior",
    next: "Próximo",
    rssFeed: "Feed RSS",
    empty: "Nenhum post publicado ainda.",
    seeProjects: "Ver projetos",
  },
} satisfies Record<Locale, Record<string, string>>;

const DEFAULT_ROOT = resolve(import.meta.dir, "..");

// ---------------------------------------------------------------------------
// Front matter
// ---------------------------------------------------------------------------

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

function normalizeLang(value: string): string {
  try {
    return Intl.getCanonicalLocales(value.trim())[0] ?? "en";
  } catch {
    return "en";
  }
}

function parseScalar(raw: string): string {
  const value = raw.trim();
  const double = /^"(?:\\.|[^"\\])*"/.exec(value)?.[0];
  if (double) {
    try {
      return JSON.parse(double);
    } catch {
      return double.slice(1, -1);
    }
  }
  const single = /^'((?:''|[^'])*)'/.exec(value);
  if (single) return single[1]!.replace(/''/g, "'");
  return value.replace(/(?:^|\s+)#.*$/, "");
}

function parseInlineArray(raw: string): string[] {
  const items = raw.match(/\s*(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^,]+)/g) ?? [];
  return items.map(parseScalar);
}

function parseFrontmatter(source: string): Record<string, string | string[]> {
  const fields: Record<string, string | string[]> = {};
  let listKey = "";

  for (const line of source.split("\n")) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && listKey) {
      const list = fields[listKey];
      if (Array.isArray(list)) list.push(parseScalar(item[1]!));
      else fields[listKey] = [parseScalar(item[1]!)];
      continue;
    }

    const field = /^([A-Za-z][\w-]*)\s*:(?:\s+(.*))?$/.exec(line);
    if (!field) continue;
    const key = field[1]!.toLowerCase();
    const value = (field[2] ?? "").trim();
    const array = /^\[(.*)\]\s*(?:#.*)?$/.exec(value);
    fields[key] = array ? parseInlineArray(array[1]!) : parseScalar(value);
    listKey = value === "" ? key : "";
  }

  return fields;
}

function parseBilingualBodies(rawBody: string, fallbackLocale: Locale): Record<Locale, string> {
  const lines = rawBody.split("\n");
  const buckets: Record<Locale, string[]> = { en: [], "pt-BR": [] };
  let active: Locale | null = null;
  let fenceChar = "";
  let fenceLen = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    const fence = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fence) {
      const ch = fence[1]![0]!;
      const len = fence[1]!.length;
      if (!fenceChar) {
        fenceChar = ch;
        fenceLen = len;
      } else if (ch === fenceChar && len >= fenceLen && trimmed === ch.repeat(len)) {
        fenceChar = "";
        fenceLen = 0;
      }
    }

    if (!fenceChar) {
      const marker = /^<!--\s*lang\s*:\s*(en|pt-br|pt)\s*-->$/i.exec(trimmed);
      if (marker) {
        active = marker[1]!.toLowerCase().startsWith("pt") ? "pt-BR" : "en";
        continue;
      }
    }

    if (active) {
      buckets[active].push(line);
    }
  }

  const clean = (arr: string[]) => arr.join("\n").replace(/^(?:[ \t]*\n)+/, "").trimEnd();
  if (active === null) {
    // Legacy single-language file without markers
    const body = rawBody.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
    return {
      en: fallbackLocale === "en" ? body : "",
      "pt-BR": fallbackLocale === "pt-BR" ? body : "",
    };
  }
  return {
    en: clean(buckets.en),
    "pt-BR": clean(buckets["pt-BR"]),
  };
}

export function getMissingTranslationFields(post: {
  en: { title: string; body: string };
  "pt-BR": { title: string; body: string };
}): string[] {
  const missing: string[] = [];
  if (!post.en.title.trim()) missing.push("EN title");
  if (!post.en.body.trim()) missing.push("EN content");
  if (!post["pt-BR"].title.trim()) missing.push("PT title");
  if (!post["pt-BR"].body.trim()) missing.push("PT content");
  return missing;
}

export function parsePostMarkdown(
  raw: string,
  fallbackSlug = "",
): { meta: PostMeta; bodies: Record<Locale, string> } {
  const source = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = /^---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/.exec(source);
  const fields = match ? parseFrontmatter(match[1] ?? "") : {};
  const rawBody = source.slice(match?.[0].length ?? 0);

  const text = (key: string): string => {
    const value = fields[key];
    return (Array.isArray(value) ? value.join(", ") : (value ?? "")).trim();
  };
  const list = (value: string | string[] | undefined): string[] =>
    (Array.isArray(value) ? value : (value ?? "").split(",")).map((tag) => tag.trim()).filter(Boolean);

  const legacyLang: Locale = normalizeLang(text("lang") || "en").toLowerCase().startsWith("pt") ? "pt-BR" : "en";
  const hasBilingualKeys =
    "title_en" in fields || "title_pt" in fields || "description_en" in fields || "description_pt" in fields;

  const enTitle = hasBilingualKeys ? text("title_en") : legacyLang === "en" ? text("title") : "";
  const ptTitle = hasBilingualKeys ? text("title_pt") : legacyLang === "pt-BR" ? text("title") : "";
  const enDesc = hasBilingualKeys ? text("description_en") : legacyLang === "en" ? text("description") : "";
  const ptDesc = hasBilingualKeys ? text("description_pt") : legacyLang === "pt-BR" ? text("description") : "";

  const slug = slugify(text("slug")) || slugify(fallbackSlug) || slugify(enTitle || ptTitle) || "untitled";
  const meta: PostMeta = {
    slug,
    date: text("date"),
    tags: [...new Set(list(fields.tags))],
    status: text("status").toLowerCase() === "published" ? "published" : "draft",
    en: { title: enTitle, description: enDesc },
    "pt-BR": { title: ptTitle, description: ptDesc },
  };
  if (text("updated")) meta.updated = text("updated");

  const bodies = parseBilingualBodies(rawBody, legacyLang);
  return { meta, bodies };
}

export function serializePostMarkdown(post: PostInput): string {
  const oneLine = (value: string) => JSON.stringify(value.replace(/\s+/g, " ").trim());
  const cleanBody = (body: string) => body.replace(/\r\n?/g, "\n").replace(/^(?:[ \t]*\n)+/, "").trimEnd();
  const lines = [
    "---",
    `slug: ${post.slug}`,
    `date: ${post.date}`,
    ...(post.updated ? [`updated: ${post.updated}`] : []),
    `tags: [${post.tags.map(oneLine).join(", ")}]`,
    `status: ${post.status}`,
    `title_en: ${oneLine(post.en.title)}`,
    `description_en: ${oneLine(post.en.description)}`,
    `title_pt: ${oneLine(post["pt-BR"].title)}`,
    `description_pt: ${oneLine(post["pt-BR"].description)}`,
    "---",
  ];
  const enBody = cleanBody(post.en.body);
  const ptBody = cleanBody(post["pt-BR"].body);
  const sections = [
    "<!-- lang:en -->",
    ...(enBody ? [enBody] : []),
    "",
    "<!-- lang:pt-BR -->",
    ...(ptBody ? [ptBody] : []),
  ];
  return `${lines.join("\n")}\n\n${sections.join("\n")}\n`;
}

export function estimateReadingTime(markdown: string): number {
  const text = markdown.replace(/\]\([^)]*\)/g, "]").replace(/https?:\/\/\S+/g, "");
  const words = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  return Math.max(1, Math.round(words / 200));
}

// ---------------------------------------------------------------------------
// Shared page shell
// ---------------------------------------------------------------------------

// Keep identical to the base block in the static pages (EN, PT, and 404).
const BASE_CSS = `
    @font-face {
      font-family: "Geist";
      src: url("/assets/fonts/geist-latin-v1.woff2") format("woff2");
      font-weight: 100 900;
      font-style: normal;
      font-display: swap;
    }

    :root {
      --bg: #131313;
      --canvas: #0e0e0e;
      --surface: #111827;
      --surface-2: #201f1f;
      --accent: #06b6d4;
      --accent-bright: #4cd7f6;
      --headline: #e5e2e1;
      --body: #bcc9cd;
      --border: #3d494c;
      --border-strong: #5a6c72;
      color-scheme: dark;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      min-height: 100vh;
      background: var(--bg);
      color: var(--body);
      font-family: "Geist", Arial, sans-serif;
      font-size: 14px;
      line-height: 1.6;
      text-rendering: optimizeLegibility;
      -webkit-font-smoothing: antialiased;
    }

    a { color: inherit; }
    svg { display: block; width: 20px; height: 20px; }

    a:focus-visible,
    button:focus-visible {
      outline: 2px solid var(--accent-bright);
      outline-offset: 3px;
    }

    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }

    .skip-link {
      position: fixed;
      top: 8px;
      left: 8px;
      z-index: 100;
      padding: 8px 16px;
      background: var(--accent-bright);
      color: #003640;
      border-radius: 4px;
      font-size: 14px;
      font-weight: 700;
      text-decoration: none;
      transform: translateY(-200%);
    }

    .skip-link:focus-visible {
      transform: translateY(0);
    }

    .page {
      min-height: 100vh;
      display: grid;
      grid-template-rows: auto 1fr auto;
      background-image: radial-gradient(rgba(6, 182, 212, 0.04) 1px, transparent 1px);
      background-size: 24px 24px;
    }

    .topbar,
    .footer {
      background: var(--bg);
      border-color: var(--border);
      border-style: solid;
    }

    .topbar { border-width: 0 0 1px; }
    .footer { border-width: 1px 0 0; }

    .bar-inner {
      width: min(100%, 640px);
      min-height: 64px;
      margin: 0 auto;
      padding: 8px 16px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px 16px;
    }

    .brand {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-height: 44px;
      border-radius: 4px;
      color: var(--accent-bright);
      font-size: 18px;
      font-weight: 700;
      line-height: 1;
      text-decoration: none;
    }

    .brand svg { color: var(--accent); }
    .brand:hover { color: var(--headline); }

    .nav {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 12px;
    }

    .nav a {
      display: inline-flex;
      align-items: center;
      min-height: 36px;
      padding: 6px 4px;
      border-bottom: 2px solid transparent;
      border-radius: 2px;
      color: var(--body);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.05em;
      text-decoration: none;
      text-transform: uppercase;
    }

    .nav a[aria-current="page"] {
      color: var(--accent);
      border-bottom-color: var(--accent);
    }

    .nav a:hover,
    .nav a:focus-visible {
      color: var(--accent-bright);
    }

    .lang-switch {
      display: flex;
      align-items: center;
      margin-right: -8px;
      color: var(--border-strong);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.05em;
      line-height: 1;
      text-transform: uppercase;
    }

    .lang-switch a,
    .lang-switch [aria-current="true"] {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 36px;
      min-height: 36px;
      border-radius: 2px;
      color: var(--body);
      text-decoration: none;
    }

    .lang-switch [aria-current="true"] {
      color: var(--accent);
      font-weight: 700;
    }

    .lang-switch a:hover,
    .lang-switch a:focus-visible {
      color: var(--accent-bright);
    }

    .lang-switch a:focus-visible { outline-offset: -2px; }

    .main {
      width: min(100%, 640px);
      margin: 0 auto;
      padding: 64px 16px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 32px;
    }
`;

const COMPONENT_CSS = `
    h1 {
      margin: 0;
      color: var(--headline);
      font-size: 32px;
      font-weight: 800;
      line-height: 1.2;
      letter-spacing: 0;
    }

    .terminal {
      width: 100%;
      background: var(--canvas);
      border: 1px solid var(--border);
    }

    .terminal-bar {
      height: 40px;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 0 12px;
      background: var(--surface-2);
      border-bottom: 1px solid var(--border);
    }

    .dot {
      flex: none;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--border);
      opacity: 0.55;
    }

    .term-name {
      min-width: 0;
      margin-left: auto;
      overflow: hidden;
      color: rgba(188, 201, 205, 0.65);
      font-size: 13px;
      line-height: 1.4;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .post-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 16px;
      color: var(--body);
      font-size: 12px;
      font-weight: 600;
      line-height: 1.4;
      letter-spacing: 0.05em;
      text-transform: uppercase;
    }

    .tags {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    .tag {
      padding: 2px 8px;
      border: 1px solid var(--border);
      border-radius: 4px;
      color: var(--body);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.5;
      overflow-wrap: anywhere;
    }

    .lang-badge {
      padding: 0 6px;
      border: 1px solid var(--border-strong);
      border-radius: 4px;
      color: var(--body);
    }

    .button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-height: 44px;
      padding: 10px 16px;
      border: 1px solid var(--border-strong);
      border-radius: 4px;
      color: var(--headline);
      font-size: 14px;
      font-weight: 700;
      line-height: 1;
      text-decoration: none;
    }

    .button svg { width: 16px; height: 16px; }
    .button:hover { border-color: var(--accent); }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
    }

    .footer .bar-inner {
      min-height: 72px;
      justify-content: center;
      padding: 16px;
    }

    .copyright {
      color: rgba(188, 201, 205, 0.8);
      font-size: 12px;
      font-weight: 500;
    }
`;

const MOBILE_CSS = `
      .bar-inner { min-height: 56px; }
      .brand { font-size: 16px; }
      .nav a { min-height: 44px; }
      .nav { order: 3; width: 100%; }
      .lang-switch a,
      .lang-switch [aria-current="true"] { min-height: 44px; }
      .main { justify-content: flex-start; padding: 32px 16px 38px; }
      h1 { font-size: 24px; }`;

const INDEX_CSS = `
    .intro {
      text-align: center;
    }

    .subtitle {
      margin: 12px 0 0;
      color: var(--body);
      font-size: 13px;
      line-height: 1.4;
    }

    .rss-link {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-height: 36px;
      margin-top: 16px;
      padding: 4px 12px;
      border: 1px solid var(--border-strong);
      border-radius: 4px;
      color: var(--accent-bright);
      font-size: 13px;
      font-weight: 600;
      text-decoration: none;
    }

    .rss-link svg { width: 16px; height: 16px; }
    .rss-link:hover { border-color: var(--accent); }

    .posts-list {
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .post-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      gap: 12px;
      min-height: 76px;
      padding: 20px 32px;
      border-bottom: 1px solid var(--border);
      text-decoration: none;
    }

    .posts-list li:last-child .post-row { border-bottom: 0; }

    .post-row:hover {
      background: var(--surface);
    }

    .post-row:focus-visible {
      position: relative;
      z-index: 1;
      background: var(--surface);
      outline-offset: -2px;
    }

    .post-title {
      display: block;
      margin-top: 8px;
      color: var(--headline);
      font-size: 16px;
      font-weight: 700;
      line-height: 1.3;
      overflow-wrap: anywhere;
    }

    .post-row:hover .post-title,
    .post-row:focus-visible .post-title {
      color: var(--accent-bright);
    }

    .post-description {
      display: block;
      margin-top: 4px;
      color: var(--body);
      font-size: 14px;
      line-height: 1.45;
      overflow-wrap: anywhere;
    }

    .post-row .tags { margin-top: 12px; }

    .arrow {
      color: var(--accent);
      font-size: 20px;
      line-height: 1;
    }

    .terminal-body {
      padding: 32px;
      display: grid;
      gap: 24px;
    }

    .empty {
      margin: 0;
      color: var(--headline);
      font-size: 16px;
    }
`;

const INDEX_MOBILE_CSS = `
      .intro { text-align: left; }
      .rss-link { min-height: 44px; }
      .post-row { padding: 16px 20px; }
      .terminal-body { padding: 24px 20px; }
      .empty { font-size: 14px; }`;

const POST_CSS = `
    .nav a.is-section {
      color: var(--accent);
      border-bottom-color: var(--accent);
    }

    /* Let wide code and tables scroll instead of widening the page. */
    .page { grid-template-columns: minmax(0, 1fr); }
    .main { gap: 16px; }

    .preview-banner {
      margin: 0;
      padding: 8px 12px;
      background: var(--surface);
      border: 1px solid var(--accent);
      border-radius: 4px;
      color: var(--accent-bright);
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.05em;
    }

    .back-link {
      align-self: flex-start;
      display: inline-flex;
      align-items: center;
      min-height: 36px;
      border-radius: 4px;
      color: var(--accent-bright);
      font-size: 13px;
      font-weight: 600;
      text-decoration: none;
    }

    .back-link:hover { color: var(--headline); }

    .post-header {
      padding: 32px;
      display: grid;
      gap: 16px;
      border-bottom: 1px solid var(--border);
    }

    h1 { overflow-wrap: anywhere; }

    .lead {
      margin: 0;
      font-size: 16px;
      line-height: 1.6;
      overflow-wrap: anywhere;
    }

    .prose {
      padding: 32px;
      font-size: 16px;
      line-height: 1.7;
      overflow-wrap: anywhere;
    }

    .prose > * { margin: 0 0 20px; }
    .prose > :last-child { margin-bottom: 0; }

    .prose h2,
    .prose h3,
    .prose h4 {
      color: var(--headline);
      font-weight: 700;
      line-height: 1.3;
      scroll-margin-top: 24px;
    }

    .prose h2 { margin-top: 40px; margin-bottom: 16px; font-size: 24px; font-weight: 800; }
    .prose h3 { margin-top: 32px; margin-bottom: 12px; font-size: 20px; }
    .prose h4 { margin-top: 24px; margin-bottom: 8px; font-size: 16px; }
    .prose > :first-child { margin-top: 0; }
    .prose strong { color: var(--headline); font-weight: 700; }

    .prose a {
      color: var(--accent-bright);
      text-decoration-thickness: 1px;
      text-underline-offset: 3px;
    }

    .prose a:hover { color: var(--headline); }

    .prose ul,
    .prose ol { padding-left: 24px; }

    .prose li { margin: 4px 0; }
    .prose li::marker { color: var(--accent); }
    .prose li > p,
    .prose li > .code-block { margin: 8px 0; }
    .prose li > ul,
    .prose li > ol { margin: 4px 0; }

    .prose blockquote {
      padding: 4px 0 4px 16px;
      border-left: 2px solid var(--accent);
    }

    .prose blockquote > * { margin: 0 0 12px; }
    .prose blockquote > :last-child { margin-bottom: 0; }

    .prose code {
      padding: 2px 4px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 4px;
      color: var(--headline);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
      font-size: 0.875em;
    }

    .code-block {
      background: var(--surface);
      border: 1px solid var(--border);
    }

    .code-lang {
      padding: 8px 16px;
      border-bottom: 1px solid var(--border);
      color: var(--accent);
      font-size: 12px;
      font-weight: 600;
      line-height: 1.4;
      letter-spacing: 0.05em;
      text-transform: uppercase;
    }

    .prose pre {
      margin: 0;
      padding: 16px;
      overflow-x: auto;
      line-height: 1.6;
      overflow-wrap: normal;
      tab-size: 2;
    }

    .prose pre code {
      padding: 0;
      background: none;
      border: 0;
      font-size: 13px;
    }

    .prose pre:focus-visible,
    .table-wrap:focus-visible {
      outline: 2px solid var(--accent-bright);
      outline-offset: 3px;
    }

    .prose img {
      display: block;
      max-width: 100%;
      height: auto;
      border: 1px solid var(--border);
    }

    .prose p img { display: inline-block; vertical-align: middle; }

    .prose figcaption {
      margin-top: 8px;
      font-size: 13px;
      line-height: 1.4;
    }

    .table-wrap { overflow-x: auto; }

    .prose table {
      width: 100%;
      border-collapse: collapse;
      font-size: 14px;
      line-height: 1.5;
      overflow-wrap: normal;
    }

    .prose th,
    .prose td {
      padding: 8px 12px;
      border: 1px solid var(--border);
      text-align: left;
      vertical-align: top;
    }

    .prose th {
      background: var(--surface-2);
      color: var(--headline);
      font-weight: 600;
    }

    .prose hr {
      height: 1px;
      margin: 32px 0;
      background: var(--border);
      border: 0;
    }

    .post-footer {
      padding: 24px 32px;
      display: grid;
      gap: 16px;
      border-top: 1px solid var(--border);
    }

    .post-nav {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }

    .post-nav a {
      min-width: 0;
      padding: 12px 16px;
      border: 1px solid var(--border-strong);
      border-radius: 4px;
      text-decoration: none;
    }

    .post-nav a:hover { border-color: var(--accent); }
    .post-nav .next { grid-column: 2; text-align: right; }

    .post-nav-label {
      display: block;
      color: var(--accent);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.05em;
      text-transform: uppercase;
    }

    .post-nav-title {
      display: block;
      color: var(--headline);
      font-weight: 600;
      line-height: 1.4;
      overflow-wrap: anywhere;
    }
`;

const POST_MOBILE_CSS = `
      .back-link { min-height: 44px; }
      .post-header,
      .prose { padding: 24px 20px; }
      .lead { font-size: 14px; }
      .prose { font-size: 15px; }
      .prose h2 { margin-top: 32px; font-size: 20px; }
      .prose h3 { margin-top: 24px; font-size: 18px; }
      .prose > :first-child { margin-top: 0; }
      .post-footer { padding: 20px; }
      .post-nav { grid-template-columns: 1fr; }
      .post-nav .next { grid-column: 1; text-align: left; }`;

const RSS_ICON =
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11a9 9 0 0 1 9 9"/><path d="M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1"/></svg>';

interface Page {
  title: string;
  ogTitle: string;
  description: string;
  path: string; // Route without the language prefix, e.g. "/blog"
  canonicalUrl?: string; // Defaults to this page's own URL
  locale: Locale;
  ogType: "website" | "article";
  extraHead?: string[];
  jsonLd: unknown;
  css: string;
  mobileCss: string;
  blogLinkAttr: string;
  main: string;
}

const postPath = (post: PostMeta, locale: Locale) => `${UI[locale].base}/blog/${post.slug}`;
const localizedPostUrl = (post: PostMeta, locale: Locale) => SITE_URL + postPath(post, locale);

/** EN | PT links to the same route in the other language. */
function renderLangSwitch(path: string, locale: Locale): string {
  const item = (target: Locale, code: string, name: string) =>
    target === locale
      ? `<span aria-current="true">${code}</span>`
      : `<a href="${UI[target].base}${path}" hreflang="${target}" lang="${target}" aria-label="${name} (${code})">${code}</a>`;
  return `        <div class="lang-switch" role="group" aria-label="${UI[locale].language}">
          ${item("en", "EN", "English")}
          <span aria-hidden="true">|</span>
          ${item("pt-BR", "PT", "Português")}
        </div>`;
}

function renderPage(page: Page): string {
  const t = UI[page.locale];
  const url = page.canonicalUrl ?? SITE_URL + t.base + page.path;
  const title = escapeHtml(page.ogTitle);
  const description = escapeHtml(page.description);
  // "<" is escaped so that post text can never close the script element.
  const jsonLd = JSON.stringify(page.jsonLd, null, 2).replace(/</g, "\\u003c").replace(/^/gm, "  ");
  const extraHead = (page.extraHead ?? []).map((tag) => `\n  ${tag}`).join("");

  return `<!doctype html>
<html lang="${page.locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#131313">
  <title>${escapeHtml(page.title)}</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="${url}">
  <link rel="alternate" hreflang="en" href="${SITE_URL}${UI.en.base}${page.path}">
  <link rel="alternate" hreflang="pt-BR" href="${SITE_URL}${UI["pt-BR"].base}${page.path}">
  <link rel="alternate" hreflang="x-default" href="${SITE_URL}${UI.en.base}${page.path}">
  <link rel="alternate" type="application/rss+xml" title="Luiz Paes — Blog" href="${t.base}/blog/feed.xml">
  <link rel="preload" href="/assets/fonts/geist-latin-v1.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <meta property="og:site_name" content="${AUTHOR}">
  <meta property="og:type" content="${page.ogType}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${url}">
  <meta property="og:image" content="${OG_IMAGE}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${t.ogImageAlt}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">
  <meta name="twitter:image" content="${OG_IMAGE}">${extraHead}
  <script type="application/ld+json">
${jsonLd}
  </script>
  <style>${BASE_CSS}${COMPONENT_CSS}${page.css}
    @media (max-width: 640px) {${MOBILE_CSS}${page.mobileCss}
    }
  </style>
</head>
<body>
  <a class="skip-link" href="#main">${t.skip}</a>
  <div class="page">
    <header class="topbar">
      <div class="bar-inner">
        <a class="brand" href="${t.base || "/"}">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v14H4z"/><path d="m7 9 3 3-3 3"/><path d="M12 15h5"/></svg>
          <span>luizpaes.dev</span>
        </a>
        <nav class="nav" aria-label="${t.navLabel}">
          <a href="${t.base || "/"}">${t.home}</a>
          <a href="${t.base}/projects">${t.projects}</a>
          <a href="${t.base}/blog" ${page.blogLinkAttr}>Blog</a>
          <a href="${t.base}/contact">${t.contact}</a>
        </nav>
${renderLangSwitch(page.path, page.locale)}
      </div>
    </header>

    <main id="main" class="main">
${page.main}
    </main>

    <footer class="footer">
      <div class="bar-inner">
        <span class="copyright">© 2027 Luiz Paes</span>
      </div>
    </footer>
  </div>
</body>
</html>
`;
}

function renderTerminalBar(name: string): string {
  return `        <div class="terminal-bar" aria-hidden="true">
          <span class="dot"></span>
          <span class="dot"></span>
          <span class="dot"></span>
          <span class="term-name">${escapeHtml(name)}</span>
        </div>`;
}

function renderDate(date: string, locale: Locale, month: "short" | "long"): string {
  // Drafts can have an unfinished date; buildSite refuses to publish one.
  if (!isValidDate(date)) return `<span>${UI[locale].noDate}</span>`;
  const text = new Intl.DateTimeFormat(locale, { year: "numeric", month, day: "numeric", timeZone: "UTC" }).format(
    new Date(`${date}T00:00:00Z`),
  );
  return `<time datetime="${date}">${escapeHtml(text)}</time>`;
}

function renderTags(tags: string[]): string {
  return tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("");
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export function renderPostPageHtml(
  post: Post,
  nav: { prev?: Post; next?: Post } = {},
  options: { preview?: boolean; locale?: Locale } = {},
): string {
  const locale = options.locale ?? "en";
  const t = UI[locale];
  const content = post[locale];
  const displayTitle = content.title || (locale === "pt-BR" ? "Sem título (PT)" : "Untitled (EN)");
  const url = localizedPostUrl(post, locale);
  const description = content.description || displayTitle;
  const published = isValidDate(post.date) ? post.date : undefined;
  const modified = post.updated && isValidDate(post.updated) ? post.updated : undefined;

  const extraHead = [
    ...(options.preview ? ['<meta name="robots" content="noindex">'] : []),
    ...(published ? [`<meta property="article:published_time" content="${published}">`] : []),
    ...(modified ?? published
      ? [`<meta property="article:modified_time" content="${modified ?? published}">`]
      : []),
    ...post.tags.map((tag) => `<meta property="article:tag" content="${escapeHtml(tag)}">`),
  ];

  const navLink = (target: Post | undefined, label: string, rel: "prev" | "next") =>
    target
      ? `
            <a class="${rel}" href="${postPath(target, locale)}" rel="${rel}"><span class="post-nav-label">${label}</span><span class="post-nav-title">${escapeHtml(target[locale].title || target.slug)}</span></a>`
      : "";
  const siblings =
    nav.prev || nav.next
      ? `
          <nav class="post-nav" aria-label="${t.morePosts}">${navLink(nav.prev, t.previous, "prev")}${navLink(nav.next, t.next, "next")}
          </nav>`
      : "";

  const banner =
    options.preview && post.status === "draft"
      ? `      <p class="preview-banner">${t.draftPreview}</p>\n`
      : "";
  const updated = modified ? `\n            <span>${t.updated} ${renderDate(modified, locale, "long")}</span>` : "";
  const lead = content.description ? `\n          <p class="lead">${escapeHtml(content.description)}</p>` : "";
  const tags = post.tags.length ? `\n          <div class="tags">${renderTags(post.tags)}</div>` : "";
  const renderedBody = content.body.trim()
    ? renderMarkdownToHtml(content.body)
    : `<p><em>${locale === "pt-BR" ? "Nenhum conteúdo em português escrito ainda." : "No English content written yet."}</em></p>`;

  return renderPage({
    title: `${displayTitle} | ${AUTHOR}`,
    ogTitle: displayTitle,
    description,
    path: `/blog/${post.slug}`,
    canonicalUrl: url,
    locale,
    ogType: "article",
    extraHead,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      headline: displayTitle,
      description,
      url,
      mainEntityOfPage: url,
      image: OG_IMAGE,
      datePublished: published,
      dateModified: modified ?? published,
      inLanguage: locale,
      keywords: post.tags.length ? post.tags : undefined,
      author: { "@type": "Person", name: AUTHOR, url: `${SITE_URL}/` },
    },
    css: POST_CSS,
    mobileCss: POST_MOBILE_CSS,
    blogLinkAttr: 'class="is-section"',
    main: `${banner}      <a class="back-link" href="${t.base}/blog">← ${t.allPosts}</a>

      <article class="terminal" aria-labelledby="post-title">
${renderTerminalBar(`${post.slug}.md`)}
        <header class="post-header">
          <div class="post-meta">
            ${renderDate(post.date, locale, "long")}${updated}
            <span>${content.readingTime} ${t.minRead}</span>
          </div>
          <h1 id="post-title">${escapeHtml(displayTitle)}</h1>${lead}${tags}
        </header>
        <div class="prose">
${renderedBody}
        </div>
        <footer class="post-footer">${siblings}
          <div class="actions">
            <a class="button" href="${t.base}/blog">${t.backToPosts}</a>
            <a class="button" href="${t.base}/blog/feed.xml">${RSS_ICON} RSS</a>
          </div>
        </footer>
      </article>`,
  });
}

export function renderBlogIndexHtml(publishedPosts: Post[], locale: Locale = "en"): string {
  const t = UI[locale];
  const rows = publishedPosts
    .map((post) => {
      const content = post[locale];
      const description = content.description
        ? `\n                <span class="post-description">${escapeHtml(content.description)}</span>`
        : "";
      const tags = post.tags.length ? `\n                <span class="tags">${renderTags(post.tags)}</span>` : "";
      return `          <li>
            <a class="post-row" href="${postPath(post, locale)}">
              <span>
                <span class="post-meta">${renderDate(post.date, locale, "short")} <span>${content.readingTime} ${t.minRead}</span></span>
                <span class="post-title">${escapeHtml(content.title)}</span>${description}${tags}
              </span>
              <span class="arrow" aria-hidden="true">›</span>
            </a>
          </li>`;
    })
    .join("\n");

  const content = publishedPosts.length
    ? `        <ul class="posts-list">
${rows}
        </ul>`
    : `        <div class="terminal-body">
          <p class="empty">${t.empty}</p>
          <div class="actions">
            <a class="button" href="${t.base}/projects">${t.seeProjects}</a>
          </div>
        </div>`;

  return renderPage({
    title: BLOG_TITLE,
    ogTitle: BLOG_TITLE,
    description: t.description,
    path: "/blog",
    locale,
    ogType: "website",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "Blog",
      name: `${AUTHOR} — Blog`,
      description: t.description,
      url: `${SITE_URL}${t.base}/blog`,
      inLanguage: locale,
      author: { "@type": "Person", name: AUTHOR, url: `${SITE_URL}/` },
      blogPost: publishedPosts.length
        ? publishedPosts.map((post) => ({
            "@type": "BlogPosting",
            headline: post[locale].title,
            url: localizedPostUrl(post, locale),
            datePublished: post.date,
            inLanguage: locale,
          }))
        : undefined,
    },
    css: INDEX_CSS,
    mobileCss: INDEX_MOBILE_CSS,
    blogLinkAttr: 'aria-current="page"',
    main: `      <section class="intro" aria-labelledby="blog-title">
        <h1 id="blog-title">Blog</h1>
        <p class="subtitle">${t.subtitle}</p>
        <a class="rss-link" href="${t.base}/blog/feed.xml">${RSS_ICON} ${t.rssFeed}</a>
      </section>

      <section class="terminal" aria-label="Posts">
${renderTerminalBar("blog.sh")}
${content}
      </section>`,
  });
}

// ---------------------------------------------------------------------------
// Feeds
// ---------------------------------------------------------------------------

function escapeXml(value: string): string {
  // Control characters are not allowed in XML 1.0, even escaped.
  return escapeHtml(value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, ""));
}

const lastChanged = (post: PostMeta) => post.updated || post.date;
const latestChange = (posts: Post[]) => posts.map(lastChanged).sort().at(-1);
const toRfc822 = (date: string) => new Date(`${date}T00:00:00Z`).toUTCString();

export function renderRssFeedXml(publishedPosts: Post[], locale: Locale = "en"): string {
  const t = UI[locale];
  const posts = [...publishedPosts].sort(byNewest);
  const items = posts
    .map((post) => {
      const content = post[locale];
      const url = localizedPostUrl(post, locale);
      const categories = post.tags.map((tag) => `\n      <category>${escapeXml(tag)}</category>`).join("");
      return `
    <item>
      <title>${escapeXml(content.title)}</title>
      <link>${url}</link>
      <guid isPermaLink="true">${url}</guid>
      <pubDate>${toRfc822(post.date)}</pubDate>
      <description>${escapeXml(content.description || content.title)}</description>${categories}
    </item>`;
    })
    .join("");
  const latest = latestChange(posts);
  // Derived from the posts, so rebuilding without changes gives the same file.
  const lastBuild = latest ? `\n    <lastBuildDate>${toRfc822(latest)}</lastBuildDate>` : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${AUTHOR} — Blog</title>
    <link>${SITE_URL}${t.base}/blog</link>
    <description>${escapeXml(t.description)}</description>
    <language>${locale}</language>
    <atom:link href="${SITE_URL}${t.base}/blog/feed.xml" rel="self" type="application/rss+xml"/>${lastBuild}${items}
  </channel>
</rss>
`;
}

export function renderSitemapXml(publishedPosts: Post[]): string {
  const entries: [url: string, lastmod?: string][] = [
    ...LOCALES.flatMap((locale): [string, string?][] => {
      const base = SITE_URL + UI[locale].base;
      return [
        [SITE_URL + (UI[locale].base || "/")],
        [`${base}/projects`],
        [`${base}/blog`, latestChange(publishedPosts)],
        [`${base}/contact`],
      ];
    }),
    ...publishedPosts.flatMap((post): [string, string][] =>
      LOCALES.map((locale) => [localizedPostUrl(post, locale), lastChanged(post)]),
    ),
  ];
  const urls = entries
    .map(([url, lastmod]) => {
      const modified = lastmod ? `\n    <lastmod>${lastmod}</lastmod>` : "";
      return `  <url>\n    <loc>${url}</loc>${modified}\n  </url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

function byNewest(a: PostMeta, b: PostMeta): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

/** All posts, drafts included, sorted by date (newest first) and then slug. */
export function loadAllPosts(rootDir: string = DEFAULT_ROOT): Post[] {
  const dir = resolve(rootDir, "content/posts");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".md") && !name.startsWith("."))
    .map((name) => {
      const filePath = join(dir, name);
      const { meta, bodies } = parsePostMarkdown(readFileSync(filePath, "utf8"), basename(name, ".md"));
      return {
        ...meta,
        en: {
          ...meta.en,
          body: bodies.en,
          readingTime: estimateReadingTime(bodies.en),
        },
        "pt-BR": {
          ...meta["pt-BR"],
          body: bodies["pt-BR"],
          readingTime: estimateReadingTime(bodies["pt-BR"]),
        },
        filePath,
      };
    })
    .sort(byNewest);
}

/** Throws before anything is written when a published post could not be served correctly. */
function validatePublished(posts: Post[]): void {
  const seen = new Map<string, string>();
  for (const post of posts) {
    const file = `content/posts/${basename(post.filePath)}`;
    if (post.slug === "index") throw new Error(`${file}: the slug "index" is reserved for the blog index.`);
    if (!isValidDate(post.date)) throw new Error(`${file}: "date" must be a valid YYYY-MM-DD date.`);
    if (post.updated && !isValidDate(post.updated)) {
      throw new Error(`${file}: "updated" must be a valid YYYY-MM-DD date.`);
    }
    const missing = getMissingTranslationFields(post);
    if (missing.length > 0) {
      throw new Error(
        `${file}: published posts require content in both English and Portuguese (missing: ${missing.join(", ")}).`,
      );
    }
    const other = seen.get(post.slug);
    if (other) throw new Error(`${file}: the slug "${post.slug}" is already used by ${other}.`);
    seen.set(post.slug, file);
  }
}

/** Repo-relative output directory of a language's blog, e.g. "pt/blog". */
const blogDir = (locale: Locale) => `${UI[locale].base}/blog`.slice(1);

export function buildSite(rootDir: string = DEFAULT_ROOT): BuildResult {
  const root = resolve(rootDir);
  const posts = loadAllPosts(root);
  const published = posts.filter((post) => post.status === "published");
  validatePublished(published);

  // Render everything first, so a failure never leaves the site half updated.
  const files = new Map<string, string>();
  for (const locale of LOCALES) {
    const dir = blogDir(locale);
    files.set(`${dir}/index.html`, renderBlogIndexHtml(published, locale));
    published.forEach((post, i) => {
      const nav = { prev: published[i + 1], next: published[i - 1] };
      files.set(`${dir}/${post.slug}.html`, renderPostPageHtml(post, nav, { locale }));
    });
    files.set(`${dir}/feed.xml`, renderRssFeedXml(published, locale));
  }
  files.set("sitemap.xml", renderSitemapXml(published));

  for (const locale of LOCALES) mkdirSync(join(root, blogDir(locale)), { recursive: true });
  for (const [path, content] of files) writeFileSync(join(root, path), content);

  const removedFiles = LOCALES.map(blogDir)
    .flatMap((dir) => readdirSync(join(root, dir)).map((name) => `${dir}/${name}`))
    .filter((path) => path.endsWith(".html") && !files.has(path))
    .sort();
  for (const path of removedFiles) rmSync(join(root, path));

  return {
    publishedCount: published.length,
    draftCount: posts.length - published.length,
    generatedFiles: [...files.keys()],
    removedFiles,
  };
}

if (import.meta.main) {
  try {
    const result = buildSite();
    console.log(`Built blog: ${result.publishedCount} published, ${result.draftCount} draft(s)`);
    for (const path of result.generatedFiles) console.log(`  wrote   ${path}`);
    for (const path of result.removedFiles) console.log(`  removed ${path}`);
  } catch (error) {
    console.error(`Build failed: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
