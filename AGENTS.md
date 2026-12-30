# AGENTS.md — homepage-vshell

## Identity
Personal homepage / digital business card and portfolio for **Luiz Paes** — a fast-loading static site with projects and contact info.

## Core directive
- **Speed is the #1 priority.** Every byte, font, script, and image must be justified. No unnecessary dependencies.
- Use the design prototypes in `/stitch-design` as the visual reference. The "Terminal Monolith" aesthetic: dark theme, cyan accent, Geist font, terminal-window card motif.

## Design system (from `stitch-design/terminal_monolith/DESIGN.md`)
- **Colors:** `#131313` (bg), `#111827` (surface), `#06b6d4` (cyan accent), `#e5e2e1` (headlines), `#bcc9cd` (body)
- **Typography:** Geist font — 32px headlines (desktop), 24px (mobile), 14px body, 12px labels, 13px code
- **Layout:** Max 640px container, tight spacing, 4px baseline grid
- **Shapes:** 4px radius small elements, 8px containers, no pills
- **Elevation:** Flat 2D — no shadows, no glass. Surface separation via tonal layers and 1px borders.

## Current state
Static site implemented with no `package.json`, no build step, no framework, and zero JavaScript:

- **Main pages:** `index.html` (home), `projects.html` (KLyric and HomeStock), `contact.html`.
- **Error page:** `404.html` (`404.sh` terminal card, `noindex`, root-relative asset paths so nested 404s still resolve).
- **Shared CSS:** critical CSS is inlined in each page; all pages share the same design tokens, Geist `@font-face`, header/footer and skip link. No external stylesheet or CDN.
- **Assets:** versioned file names (`-v1`) under `assets/`, including the self-hosted Geist WOFF2 font (`assets/fonts/geist-latin-v1.woff2`), avatar and project screenshots.
- **Technical SEO:** canonical clean URLs (`/`, `/projects`, `/contact`), Open Graph/Twitter meta tags, `robots.txt`, `sitemap.xml`, and a 1200×630 Open Graph image at `assets/img/og-image-v1.png`.
- **Deployment:** Vercel static deploy configured by `vercel.json` (`cleanUrls`, immutable caching for `/assets/*`, security headers and CSP). `.vercelignore` keeps internal docs and design artifacts out of production.
- **Intentional decisions:** `16px` text for intro/descriptions and square corners on `.terminal` cards (desktop) are deliberate design choices; do not revert them to 14px or rounded cards.

## Stitch design screens
- `stitch-design/luiz_paes_personal_homepage_terminal_desktop/code.html` — desktop homepage
- `stitch-design/luiz_paes_personal_homepage_terminal_mobile/code.html` — mobile homepage
- `stitch-design/luiz_paes_contact_desktop/code.html` — desktop contact page
- `stitch-design/luiz_paes_contact_mobile/code.html` — mobile contact page
- `stitch-design/terminal_monolith/DESIGN.md` — full design token reference

## Notes
- `/stitch-design` is gitignored and is reference material only, not source code; `.vercelignore` excludes it and the internal docs (`AGENTS.md`, `PLAN.md`, `README.md`) from deployment.
- `PLAN.md` is a historical document describing the initial two-page plan; the current architecture is this file.
- No commits yet on `main` for the current implementation branch.
