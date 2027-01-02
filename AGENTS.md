# AGENTS.md — luizpaes-homepage

Personal static site for **Luiz Paes** (`https://www.luizpaes.dev`).

## Non-negotiable rules
- **Speed first:** plain HTML5, inline critical CSS, **zero JavaScript**, no frameworks, no build step on Vercel, no external CDNs.
- **Root-relative paths:** always use `/`, `/projects`, `/blog`, `/blog/<slug>`, `/blog/feed.xml`, `/contact`, `/favicon.svg`, and `/assets/...` (Vercel `cleanUrls: true`, also required for nested `404.html` routes).
- **Two languages:** English on the root routes, Brazilian Portuguese (`pt-BR`) mirrored under `/pt` (`/pt`, `/pt/projects`, `/pt/blog`, `/pt/blog/<slug>`, `/pt/blog/feed.xml`, `/pt/contact`). Any copy or markup change goes in both. Every page has the `EN | PT` switcher (`.lang-switch` in `.topbar`) pointing to its exact counterpart, plus `hreflang` `en`, `pt-BR` and `x-default` links (except `404.html`, English only, switcher → `/` and `/pt`).
- **Versioned assets:** `/assets/*` is cached with `immutable` (`1 year`). Bump `-v1` → `-v2` in filenames whenever an asset changes.

## Structure
- `index.html`, `projects.html`, `contact.html`, their `pt/` mirrors, and `404.html` — all share the same base CSS tokens, `@font-face` (Geist), skip link, header/nav/footer, and `a:focus-visible` (`2px solid #4cd7f6`, `3px` offset). Keep the base block identical across all seven pages and `BASE_CSS` in `studio/site-builder.ts`.
- `content/posts/<slug>.md` — bilingual blog source: Markdown with front matter (`slug`, `date`, `updated`, `tags`, `status: draft|published`, `title_en`, `description_en`, `title_pt`, `description_pt`) and `<!-- lang:en -->` / `<!-- lang:pt-BR -->` body sections. Both languages are required to publish.
- `blog/` and `pt/blog/` (`index.html`, `<slug>.html`, `feed.xml`), `sitemap.xml` — **generated, never edit by hand**. Run `bun run studio/site-builder.ts` and commit the output. Drafts are never generated. Each language route renders its matching translation (`en` on `/blog/<slug>`, `pt-BR` on `/pt/blog/<slug>`) with its own canonical URL and `hreflang` pair.
- `studio/` — local-only tooling (zero-dependency Bun + TypeScript): `markdown.ts` (Markdown → HTML, raw HTML escaped), `site-builder.ts` (generator), and the private post editor. `studio/` and `content/` are not deployed (`.vercelignore`).
- Post images live in `/assets/...`; the CSP (`img-src 'self'`) blocks images from other hosts.
- `assets/fonts/geist-latin-v1.woff2` — single self-hosted variable font (`100 900`, `font-display: swap`, preloaded).
- `assets/img/` — WebP images + `og-image-v1.png` (`1200×630`).
- `vercel.json`, `.vercelignore`, `robots.txt`, `sitemap.xml` — Vercel headers (`CSP` with `script-src 'none'`), cache rules, and SEO.

## Design system ("Terminal Monolith")
- **Colors:** `#131313` bg, `#0e0e0e` canvas, `#111827` surface, `#201f1f` surface-2, `#06b6d4` accent, `#4cd7f6` accent-bright, `#e5e2e1` headline, `#bcc9cd` body, `#3d494c` border, `#5a6c72` border-strong.
- **Layout:** flat 2D (no shadows/glass), `640px` max `.main` with `16px` horizontal padding (`608px` `.terminal` on desktop), 4px grid, `4px` radius on controls/badges (no pills), square corners on `.terminal`. Keep `.page` as `grid` on mobile so the footer stays anchored.
- **Typography:** Geist — `32px` H1 desktop / `24px` mobile, `16px` intro/descriptions desktop (`14px` mobile), `14px` base, `12px` uppercase labels.
