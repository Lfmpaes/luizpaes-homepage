# Blog Studio (Tailscale-Only Editor)

Local writing studio and static generator for **luizpaes.dev**.
Excluded from Vercel deployments via `.vercelignore` — only the generated static HTML5 pages (`blog/`, `sitemap.xml`, and versioned `/assets/img/blog/*`) are deployed publicly.

## Architecture

- `content/posts/<slug>.md` — Markdown source files with YAML frontmatter (`status: draft | published`).
- `studio/markdown.ts` + `studio/site-builder.ts` — Zero-dependency static site generator (`bun run studio/site-builder.ts`). Produces pure zero-JS HTML5 (`blog/index.html`, `blog/<slug>.html`), RSS (`blog/feed.xml`), and `sitemap.xml`.
- `studio/server.ts` + `studio/editor.html` — Tailscale-only web editor with live Terminal Monolith preview, drag-and-drop versioned image uploads, and one-click `git commit` + `git push` publishing.

## Tailscale-Only Security

1. **Interface bind:** By default (`STUDIO_HOST=tailscale`), binds strictly to the `tailscale0` IPv4 interface (`100.64.0.0/10`) — never `0.0.0.0`. Set `STUDIO_HOST=127.0.0.1` when fronting with `tailscale serve`.
2. **Client IP allowlist:** Rejects any request whose peer IP is not loopback or inside Tailscale CGNAT (`100.64.0.0/10`) / ULA (`fd7a:115c:a1e0::/48`).
3. **CSRF protection:** All mutating API requests require same-origin headers and `X-Studio-Request: 1`.

## Running & Service Management

```bash
# Run manually
./studio/start.sh

# Rebuild static blog pages from CLI
bun run studio/site-builder.ts

# Manage the systemd user service on bluebox
systemctl --user status luizpaes-blog-editor.service
systemctl --user restart luizpaes-blog-editor.service
journalctl --user -u luizpaes-blog-editor.service -f
```
