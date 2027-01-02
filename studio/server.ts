#!/usr/bin/env bun
import { mkdir, unlink, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import path from "node:path";
import {
  buildSite,
  estimateReadingTime,
  getMissingTranslationFields,
  loadAllPosts,
  renderPostPageHtml,
  serializePostMarkdown,
  slugify,
  type Locale,
  type Post,
  type PostInput,
} from "./site-builder.ts";

const ROOT_DIR = path.resolve(import.meta.dir, "..");
const POSTS_DIR = path.join(ROOT_DIR, "content", "posts");
const BLOG_IMG_DIR = path.join(ROOT_DIR, "assets", "img", "blog");
const EDITOR_HTML_PATH = path.join(import.meta.dir, "editor.html");

const PORT = Number.parseInt(process.env.STUDIO_PORT ?? "4321", 10);
const HOST_SETTING = (process.env.STUDIO_HOST ?? "tailscale").trim();
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED_SLUGS = new Set(["index", "feed", "rss", "sitemap", "api", "studio", "new"]);
const ALLOWED_IMAGE_EXTS = new Map<string, string>([
  ["image/webp", "webp"],
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/avif", "avif"],
]);

let gitLock: Promise<void> = Promise.resolve();

function withGitLock<T>(fn: () => Promise<T>): Promise<T> {
  const previous = gitLock;
  let release!: () => void;
  gitLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  return previous.then(fn).finally(() => release());
}

function isTailscaleIPv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  // Tailscale CGNAT range: 100.64.0.0/10 (100.64.0.0 - 100.127.255.255)
  return nums[0] === 100 && nums[1] >= 64 && nums[1] <= 127;
}

function isTailscaleIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  return normalized.startsWith("fd7a:115c:a1e0:");
}

function isLoopbackIp(ip: string): boolean {
  return ip === "127.0.0.1" || ip === "::1" || ip.startsWith("127.");
}

function normalizeIp(raw: string | undefined): string {
  if (!raw) return "";
  let ip = raw.trim();
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  return ip;
}

function isAllowedClientIp(raw: string | undefined): boolean {
  const ip = normalizeIp(raw);
  if (!ip) return false;
  return isLoopbackIp(ip) || isTailscaleIPv4(ip) || isTailscaleIPv6(ip);
}

function detectTailscaleIPv4(): string | null {
  const ifaces = networkInterfaces();
  // Prefer explicit tailscale0 interface
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    if (name === "tailscale0" || name.startsWith("ts")) {
      for (const entry of entries) {
        if (entry.family === "IPv4" && !entry.internal && isTailscaleIPv4(entry.address)) {
          return entry.address;
        }
      }
    }
  }
  // Fallback: any non-internal 100.64.0.0/10 address
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal && isTailscaleIPv4(entry.address)) {
        return entry.address;
      }
    }
  }
  return null;
}

function resolveBindHost(): { hostname: string; tailscaleIp: string | null; mode: string } {
  const tailscaleIp = detectTailscaleIPv4();
  if (HOST_SETTING === "127.0.0.1" || HOST_SETTING === "localhost" || HOST_SETTING === "::1") {
    return { hostname: HOST_SETTING, tailscaleIp, mode: "loopback" };
  }
  if (HOST_SETTING === "tailscale") {
    if (tailscaleIp) {
      return { hostname: tailscaleIp, tailscaleIp, mode: "tailscale-direct" };
    }
    console.warn("[studio] Tailscale IPv4 interface not detected; falling back safely to 127.0.0.1");
    return { hostname: "127.0.0.1", tailscaleIp: null, mode: "loopback-fallback" };
  }
  if (isTailscaleIPv4(HOST_SETTING) || isLoopbackIp(HOST_SETTING)) {
    return { hostname: HOST_SETTING, tailscaleIp, mode: "explicit" };
  }
  throw new Error(
    `Refusing to bind STUDIO_HOST="${HOST_SETTING}". Only loopback (127.0.0.1) or Tailscale IPs (100.64.0.0/10) are allowed.`,
  );
}

function isAllowedOrigin(req: Request): boolean {
  const fetchSite = req.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }

  const origin = req.headers.get("origin");
  if (!origin) return true;

  try {
    const originUrl = new URL(origin);
    const reqHost = (req.headers.get("host") ?? "").split(":")[0].toLowerCase();
    const originHost = originUrl.hostname.toLowerCase();
    if (originHost === reqHost) return true;
    if (originHost === "localhost" || originHost === "127.0.0.1") return true;
    if (originHost.endsWith(".ts.net")) return true;
    if (isTailscaleIPv4(originHost)) return true;
    return false;
  } catch {
    return false;
  }
}

function securityHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "no-referrer",
    ...extra,
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: securityHeaders({
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    }),
  });
}

function errorResponse(message: string, status = 400, details?: unknown): Response {
  return jsonResponse({ error: message, ...(details ? { details } : {}) }, status);
}

function validateSlug(raw: string): string | null {
  const cleaned = slugify(raw);
  if (!cleaned || cleaned.length > 100) return null;
  if (!SLUG_RE.test(cleaned)) return null;
  if (RESERVED_SLUGS.has(cleaned)) return null;
  return cleaned;
}

function validateDate(raw: string | undefined, fallback?: string): string {
  const trimmed = (raw ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = new Date(`${trimmed}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(trimmed)) {
      return trimmed;
    }
  }
  if (fallback !== undefined) return fallback;
  return new Date().toISOString().slice(0, 10);
}

function extractLocalized(
  raw: unknown,
): { title: string; description: string; body: string } {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    title: String(obj.title ?? "").trim(),
    description: String(obj.description ?? "").trim(),
    body: String(obj.body ?? ""),
  };
}

function normalizeLocale(raw: unknown): Locale {
  return String(raw ?? "").toLowerCase().startsWith("pt") ? "pt-BR" : "en";
}

function normalizeTags(input: unknown): string[] {
  if (Array.isArray(input)) {
    return Array.from(
      new Set(
        input
          .map((t) => String(t).trim().toLowerCase())
          .filter((t) => t.length > 0 && t.length <= 32),
      ),
    ).slice(0, 10);
  }
  if (typeof input === "string") {
    return normalizeTags(input.split(","));
  }
  return [];
}

async function runCmd(
  cmd: string[],
  cwd = ROOT_DIR,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout: stdout.trim(), stderr: stderr.trim() };
}

async function getGitSummary() {
  const [branchRes, statusRes, logRes] = await Promise.all([
    runCmd(["git", "rev-parse", "--abbrev-ref", "HEAD"]),
    runCmd(["git", "status", "--porcelain=v1", "-uall"]),
    runCmd(["git", "log", "-n", "5", "--pretty=format:%h|%cs|%s"]),
  ]);

  const files = statusRes.stdout
    ? statusRes.stdout.split("\n").map((line) => ({
        status: line.slice(0, 2).trim() || "M",
        path: line.slice(3).trim(),
      }))
    : [];

  const recentCommits = logRes.stdout
    ? logRes.stdout.split("\n").map((line) => {
        const [hash, date, ...subjectParts] = line.split("|");
        return { hash, date, subject: subjectParts.join("|") };
      })
    : [];

  return {
    branch: branchRes.stdout || "main",
    clean: files.length === 0,
    changes: files,
    recentCommits,
  };
}

async function getTailscaleDnsName(): Promise<string | null> {
  try {
    const res = await runCmd(["tailscale", "status", "--json"]);
    if (res.exitCode !== 0 || !res.stdout) return null;
    const parsed = JSON.parse(res.stdout) as { Self?: { DNSName?: string } };
    const dns = parsed.Self?.DNSName?.replace(/\.$/, "");
    return dns || null;
  } catch {
    return null;
  }
}

function safeResolveUnder(baseDir: string, relPath: string): string | null {
  const resolved = path.resolve(baseDir, relPath.replace(/^\/+/, ""));
  if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

async function serveStaticFile(filePath: string): Promise<Response | null> {
  if (!existsSync(filePath)) return null;
  const info = await stat(filePath).catch(() => null);
  if (!info || !info.isFile()) return null;
  const file = Bun.file(filePath);
  return new Response(file, {
    headers: securityHeaders({
      "Cache-Control": "no-cache",
    }),
  });
}

async function serveSitePreview(pathname: string): Promise<Response> {
  let rel = pathname.replace(/^\/site\/?/, "");
  if (rel === "" || rel === "/") {
    rel = "index.html";
  }

  // Try direct file, cleanUrl .html, or directory/index.html
  const candidates = [rel];
  if (!rel.includes(".") && !rel.endsWith("/")) {
    candidates.push(`${rel}.html`, `${rel}/index.html`);
  } else if (rel.endsWith("/")) {
    candidates.push(`${rel}index.html`);
  }

  for (const candidate of candidates) {
    const target = safeResolveUnder(ROOT_DIR, candidate);
    if (!target) continue;
    // Never expose studio/ or content/ or dotfiles via /site preview
    const repoRel = path.relative(ROOT_DIR, target);
    if (
      repoRel.startsWith("studio") ||
      repoRel.startsWith("content") ||
      repoRel.startsWith(".")
    ) {
      continue;
    }
    const res = await serveStaticFile(target);
    if (res) {
      // Rewrite root-relative page links inside /site preview so navigating inside preview stays in /site
      if (target.endsWith(".html")) {
        const html = await res.text();
        const rewritten = html
          .replace(/href="\/(pt(?:\/(?:projects|blog|contact)(?:\/[^"#?]*)?)?(?:[#?][^"]*)?)"/g, 'href="/site/$1"')
          .replace(/href="\/((?:projects|blog|contact)(?:\/[^"#?]*)?(?:[#?][^"]*)?)"/g, 'href="/site/$1"')
          .replace(/href="\/"/g, 'href="/site/"');
        return new Response(rewritten, {
          headers: securityHeaders({
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          }),
        });
      }
      return res;
    }
  }

  const notFoundPath = path.join(ROOT_DIR, "404.html");
  if (existsSync(notFoundPath)) {
    return new Response(Bun.file(notFoundPath), {
      status: 404,
      headers: securityHeaders({ "Content-Type": "text/html; charset=utf-8" }),
    });
  }
  return new Response("Not Found", { status: 404, headers: securityHeaders() });
}

async function handleImageUpload(req: Request): Promise<Response> {
  const form = await req.formData().catch(() => null);
  if (!form) return errorResponse("Invalid multipart form data", 400);

  const file = form.get("file");
  if (!(file instanceof File)) {
    return errorResponse("Missing image file", 400);
  }
  if (file.size === 0) {
    return errorResponse("Empty image file", 400);
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return errorResponse("Image exceeds 10 MB limit", 413);
  }

  const ext = ALLOWED_IMAGE_EXTS.get(file.type);
  if (!ext) {
    return errorResponse(
      `Unsupported image type "${file.type}". Allowed: WebP, PNG, JPEG, GIF, AVIF.`,
      415,
    );
  }

  const rawSlug = String(form.get("slug") ?? "post");
  const slugPrefix = slugify(rawSlug) || "post";
  const baseName = slugify(path.basename(file.name || "image", path.extname(file.name || ""))) || "image";

  await mkdir(BLOG_IMG_DIR, { recursive: true });

  // Respect AGENTS.md versioned assets rule (-v1, -v2, ...)
  let version = 1;
  let filename = `${slugPrefix}-${baseName}-v${version}.${ext}`;
  while (existsSync(path.join(BLOG_IMG_DIR, filename))) {
    version += 1;
    filename = `${slugPrefix}-${baseName}-v${version}.${ext}`;
  }

  const destPath = path.join(BLOG_IMG_DIR, filename);
  const bytes = await file.arrayBuffer();
  await Bun.write(destPath, bytes);

  const webPath = `/assets/img/blog/${filename}`;
  const altText = baseName.replace(/-/g, " ");
  return jsonResponse(
    {
      filename,
      path: webPath,
      markdown: `![${altText}](${webPath})`,
      size: file.size,
    },
    201,
  );
}

async function handleApi(req: Request, url: URL): Promise<Response> {
  const method = req.method.toUpperCase();
  const pathname = url.pathname;

  // Enforce CSRF protection on mutating API calls
  if (method !== "GET" && method !== "HEAD") {
    if (!isAllowedOrigin(req)) {
      return errorResponse("Forbidden origin", 403);
    }
    if (req.headers.get("x-studio-request") !== "1") {
      return errorResponse("Missing required X-Studio-Request header", 403);
    }
  }

  // GET /api/info
  if (method === "GET" && pathname === "/api/info") {
    const posts = loadAllPosts(ROOT_DIR);
    const git = await getGitSummary();
    return jsonResponse({
      siteUrl: "https://www.luizpaes.dev",
      bind: bindInfo,
      tailscaleDns: tailscaleDnsName,
      tailscaleUser: {
        login: req.headers.get("tailscale-user-login") || null,
        name: req.headers.get("tailscale-user-name") || null,
      },
      counts: {
        total: posts.length,
        published: posts.filter((p) => p.status === "published").length,
        drafts: posts.filter((p) => p.status === "draft").length,
      },
      git,
    });
  }

  // GET /api/posts
  if (method === "GET" && pathname === "/api/posts") {
    const posts = loadAllPosts(ROOT_DIR);
    return jsonResponse({ posts });
  }

  // GET /api/posts/:slug
  if (method === "GET" && pathname.startsWith("/api/posts/")) {
    const slug = validateSlug(decodeURIComponent(pathname.slice("/api/posts/".length)));
    if (!slug) return errorResponse("Invalid post slug", 400);
    const post = loadAllPosts(ROOT_DIR).find((p) => p.slug === slug);
    if (!post) return errorResponse("Post not found", 404);
    return jsonResponse({ post });
  }

  // PUT /api/posts/:slug
  if (method === "PUT" && pathname.startsWith("/api/posts/")) {
    const targetSlug = validateSlug(decodeURIComponent(pathname.slice("/api/posts/".length)));
    if (!targetSlug) {
      return errorResponse("Invalid slug. Use lowercase letters, numbers, and hyphens.", 400);
    }

    const payload = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!payload) return errorResponse("Invalid JSON payload", 400);

    const en = extractLocalized(payload.en);
    const pt = extractLocalized(payload["pt-BR"] ?? payload.pt);
    const status = payload.status === "published" ? "published" : "draft";

    if (!en.title && !pt.title) {
      return errorResponse("Adicione um título (em EN ou PT) antes de salvar.", 400);
    }

    if (status === "published") {
      const missing = getMissingTranslationFields({ en, "pt-BR": pt });
      if (missing.length > 0) {
        return errorResponse(
          `Não é possível publicar sem conteúdo nos dois idiomas. Faltando: ${missing.join(", ")}.`,
          400,
          { missing },
        );
      }
    }

    const previousSlugRaw = typeof payload.previousSlug === "string" ? payload.previousSlug.trim() : "";
    const previousSlug = previousSlugRaw ? validateSlug(previousSlugRaw) : null;
    const isRename = Boolean(previousSlug && previousSlug !== targetSlug);

    const targetFile = path.join(POSTS_DIR, `${targetSlug}.md`);
    if (isRename && existsSync(targetFile)) {
      return errorResponse(`A post with slug "${targetSlug}" already exists.`, 409);
    }

    const postInput: PostInput = {
      slug: targetSlug,
      date: validateDate(typeof payload.date === "string" ? payload.date : undefined),
      updated: validateDate(typeof payload.updated === "string" ? payload.updated : undefined, ""),
      tags: normalizeTags(payload.tags),
      status,
      en,
      "pt-BR": pt,
    };

    await mkdir(POSTS_DIR, { recursive: true });

    const hadTarget = existsSync(targetFile);
    const prevTargetContent = hadTarget ? await Bun.file(targetFile).text() : null;
    const oldFile = isRename && previousSlug ? path.join(POSTS_DIR, `${previousSlug}.md`) : null;
    const prevOldContent = oldFile && existsSync(oldFile) ? await Bun.file(oldFile).text() : null;

    await Bun.write(targetFile, serializePostMarkdown(postInput));
    if (oldFile && prevOldContent !== null) {
      await unlink(oldFile);
    }

    let build;
    try {
      build = buildSite(ROOT_DIR);
    } catch (err) {
      // Roll back filesystem write if static build validation failed
      if (hadTarget && prevTargetContent !== null) {
        await Bun.write(targetFile, prevTargetContent);
      } else if (existsSync(targetFile)) {
        await unlink(targetFile);
      }
      if (oldFile && prevOldContent !== null) {
        await Bun.write(oldFile, prevOldContent);
      }
      const message = err instanceof Error ? err.message : "Failed to build site";
      return errorResponse(message, 400);
    }

    const savedPost: Post = {
      slug: postInput.slug,
      date: postInput.date,
      ...(postInput.updated ? { updated: postInput.updated } : {}),
      tags: postInput.tags,
      status: postInput.status,
      en: { ...en, readingTime: estimateReadingTime(en.body) },
      "pt-BR": { ...pt, readingTime: estimateReadingTime(pt.body) },
      filePath: targetFile,
    };
    const git = await getGitSummary();

    return jsonResponse({ post: savedPost, build, git });
  }

  // DELETE /api/posts/:slug
  if (method === "DELETE" && pathname.startsWith("/api/posts/")) {
    const slug = validateSlug(decodeURIComponent(pathname.slice("/api/posts/".length)));
    if (!slug) return errorResponse("Invalid post slug", 400);

    const filePath = path.join(POSTS_DIR, `${slug}.md`);
    if (!existsSync(filePath)) return errorResponse("Post not found", 404);

    await unlink(filePath);
    const build = buildSite(ROOT_DIR);
    const git = await getGitSummary();
    return jsonResponse({ deleted: slug, build, git });
  }

  // POST /api/preview
  if (method === "POST" && pathname === "/api/preview") {
    const payload = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!payload) return errorResponse("Invalid JSON payload", 400);

    const locale = normalizeLocale(payload.locale);
    const en = extractLocalized(payload.en);
    const pt = extractLocalized(payload["pt-BR"] ?? payload.pt);
    const slug =
      validateSlug(String(payload.slug ?? "")) || slugify(en.title || pt.title) || "preview";

    const post: Post = {
      slug,
      date: validateDate(typeof payload.date === "string" ? payload.date : undefined),
      updated: validateDate(typeof payload.updated === "string" ? payload.updated : undefined, ""),
      tags: normalizeTags(payload.tags),
      status: payload.status === "published" ? "published" : "draft",
      en: { ...en, readingTime: estimateReadingTime(en.body) },
      "pt-BR": { ...pt, readingTime: estimateReadingTime(pt.body) },
      filePath: path.join(POSTS_DIR, `${slug}.md`),
    };

    const html = renderPostPageHtml(post, undefined, { preview: true, locale });
    return new Response(html, {
      status: 200,
      headers: securityHeaders({
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      }),
    });
  }

  // POST /api/build
  if (method === "POST" && pathname === "/api/build") {
    const build = buildSite(ROOT_DIR);
    const git = await getGitSummary();
    return jsonResponse({ build, git });
  }

  // POST /api/images
  if (method === "POST" && pathname === "/api/images") {
    return handleImageUpload(req);
  }

  // GET /api/images
  if (method === "GET" && pathname === "/api/images") {
    if (!existsSync(BLOG_IMG_DIR)) return jsonResponse({ images: [] });
    const entries = await readdir(BLOG_IMG_DIR);
    const images = entries
      .filter((name) => !name.startsWith("."))
      .sort()
      .map((name) => ({ name, path: `/assets/img/blog/${name}` }));
    return jsonResponse({ images });
  }

  // GET /api/git/status
  if (method === "GET" && pathname === "/api/git/status") {
    const git = await getGitSummary();
    return jsonResponse({ git });
  }

  // POST /api/publish
  if (method === "POST" && pathname === "/api/publish") {
    const payload = (await req.json().catch(() => ({}))) as {
      commitMessage?: string;
      push?: boolean;
      includeSiteFiles?: boolean;
    };

    return withGitLock(async () => {
      const build = buildSite(ROOT_DIR);

      const candidatePaths = ["content/posts", "blog", "pt/blog", "sitemap.xml", "assets/img/blog"];
      if (payload.includeSiteFiles) {
        candidatePaths.push(
          "index.html",
          "projects.html",
          "contact.html",
          "404.html",
          "pt",
          "vercel.json",
          ".vercelignore",
          "AGENTS.md",
          "studio",
        );
      }

      const existingToAdd = candidatePaths.filter((rel) => existsSync(path.join(ROOT_DIR, rel)));
      if (existingToAdd.length > 0) {
        const addRes = await runCmd(["git", "add", "-A", "--", ...existingToAdd]);
        if (addRes.exitCode !== 0) {
          return errorResponse("git add failed", 500, { stderr: addRes.stderr });
        }
      }

      const stagedCheck = await runCmd(["git", "diff", "--cached", "--name-only"]);
      const stagedFiles = stagedCheck.stdout ? stagedCheck.stdout.split("\n").filter(Boolean) : [];

      let committed = false;
      let commitHash: string | null = null;
      const commitMessage =
        String(payload.commitMessage ?? "")
          .replace(/[\r\n]+/g, " ")
          .trim()
          .slice(0, 140) || "blog: update posts";

      if (stagedFiles.length > 0) {
        const commitRes = await runCmd(["git", "commit", "-m", commitMessage]);
        if (commitRes.exitCode !== 0) {
          return errorResponse("git commit failed", 500, {
            stdout: commitRes.stdout,
            stderr: commitRes.stderr,
          });
        }
        committed = true;
        const hashRes = await runCmd(["git", "rev-parse", "--short", "HEAD"]);
        commitHash = hashRes.stdout || null;
      }

      let pushed = false;
      let pushOutput = "";
      const shouldPush = payload.push !== false;
      if (shouldPush) {
        const branchRes = await runCmd(["git", "rev-parse", "--abbrev-ref", "HEAD"]);
        const branch = branchRes.stdout || "main";
        const pushRes = await runCmd(["git", "push", "origin", branch]);
        if (pushRes.exitCode !== 0) {
          const git = await getGitSummary();
          return errorResponse("git push failed", 500, {
            committed,
            commitHash,
            stagedFiles,
            stdout: pushRes.stdout,
            stderr: pushRes.stderr,
            git,
          });
        }
        pushed = true;
        pushOutput = [pushRes.stdout, pushRes.stderr].filter(Boolean).join("\n");
      }

      const git = await getGitSummary();
      return jsonResponse({
        ok: true,
        build,
        committed,
        commitHash,
        stagedFiles,
        pushed,
        pushOutput,
        git,
      });
    });
  }

  return errorResponse("API route not found", 404);
}

const bindInfo = resolveBindHost();
const tailscaleDnsName = await getTailscaleDnsName();

const server = Bun.serve({
  hostname: bindInfo.hostname,
  port: PORT,
  async fetch(req, srv) {
    const clientIp = srv.requestIP(req)?.address;
    if (!isAllowedClientIp(clientIp)) {
      return new Response("403 Forbidden — Tailscale network access only.", {
        status: 403,
        headers: securityHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
      });
    }

    const url = new URL(req.url);
    const pathname = url.pathname;

    if (pathname === "/" || pathname === "/studio" || pathname === "/studio/") {
      return new Response(Bun.file(EDITOR_HTML_PATH), {
        headers: securityHeaders({
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        }),
      });
    }

    if (pathname === "/healthz") {
      return jsonResponse({ ok: true, mode: bindInfo.mode });
    }

    if (pathname.startsWith("/api/")) {
      try {
        return await handleApi(req, url);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Internal server error";
        console.error("[studio] API error:", err);
        return errorResponse(message, 500);
      }
    }

    if (pathname === "/favicon.svg") {
      const res = await serveStaticFile(path.join(ROOT_DIR, "favicon.svg"));
      if (res) return res;
    }

    if (pathname.startsWith("/assets/")) {
      const target = safeResolveUnder(path.join(ROOT_DIR, "assets"), pathname.slice("/assets/".length));
      if (target) {
        const res = await serveStaticFile(target);
        if (res) return res;
      }
      return new Response("Not Found", { status: 404, headers: securityHeaders() });
    }

    if (pathname === "/site" || pathname.startsWith("/site/")) {
      return serveSitePreview(pathname);
    }

    return new Response("Not Found", { status: 404, headers: securityHeaders() });
  },
});

console.log(`[studio] Luiz Paes Blog Studio listening on http://${server.hostname}:${server.port} (${bindInfo.mode})`);
if (tailscaleDnsName && bindInfo.mode === "tailscale-direct") {
  console.log(`[studio] Tailscale URL: http://${tailscaleDnsName}:${server.port}`);
}
