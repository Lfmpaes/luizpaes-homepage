# AGENTS.md — luizpaes-homepage

Personal static site for **Luiz Paes** (`https://www.luizpaes.dev`).

## Non-negotiable rules
- **Speed first:** plain HTML5, inline critical CSS, **zero JavaScript**, no frameworks, no build step, no external CDNs.
- **Root-relative paths:** always use `/`, `/projects`, `/contact`, `/favicon.svg`, and `/assets/...` (Vercel `cleanUrls: true`, also required for nested `404.html` routes).
- **Versioned assets:** `/assets/*` is cached with `immutable` (`1 year`). Bump `-v1` → `-v2` in filenames whenever an asset changes.

## Structure
- `index.html`, `projects.html`, `contact.html`, `404.html` — all share the same base CSS tokens, `@font-face` (Geist), skip link, header/nav/footer, and `a:focus-visible` (`2px solid #4cd7f6`, `3px` offset). Keep the base block identical across all four pages.
- `assets/fonts/geist-latin-v1.woff2` — single self-hosted variable font (`100 900`, `font-display: swap`, preloaded).
- `assets/img/` — WebP images + `og-image-v1.png` (`1200×630`).
- `vercel.json`, `.vercelignore`, `robots.txt`, `sitemap.xml` — Vercel headers (`CSP` with `script-src 'none'`), cache rules, and SEO.

## Design system ("Terminal Monolith")
- **Colors:** `#131313` bg, `#0e0e0e` canvas, `#111827` surface, `#201f1f` surface-2, `#06b6d4` accent, `#4cd7f6` accent-bright, `#e5e2e1` headline, `#bcc9cd` body, `#3d494c` border, `#5a6c72` border-strong.
- **Layout:** flat 2D (no shadows/glass), `640px` max `.main` with `16px` horizontal padding (`608px` `.terminal` on desktop), 4px grid, `4px` radius on controls/badges (no pills), square corners on `.terminal`. Keep `.page` as `grid` on mobile so the footer stays anchored.
- **Typography:** Geist — `32px` H1 desktop / `24px` mobile, `16px` intro/descriptions desktop (`14px` mobile), `14px` base, `12px` uppercase labels.
