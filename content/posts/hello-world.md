---
title: "Hello, world"
slug: hello-world
date: 2027-01-01
description: "A starter draft that shows what posts on this blog can contain. Edit or replace it before publishing."
tags: ["meta", "markdown"]
status: draft
lang: en
---

This is a starter draft. It stays out of the public site until `status` changes from `draft` to `published`, so use it to try out the studio.

## Writing

Posts are plain Markdown files in `content/posts/`. You can write **bold**, *italic*, ~~struck~~ text, and links to [projects](/projects) or [other sites](https://github.com/Lfmpaes).

- One file per post
- No JavaScript in the published page
- Drafts are only visible in the studio

> Small, sharp software starts with a small, sharp note about why it should exist.

## Code

Fenced blocks can name a language:

```sh
# Rebuild the blog from content/posts
bun run studio/site-builder.ts
```

## Front matter

| Field | Example | Required to publish |
| --- | --- | --- |
| `title` | `"Hello, world"` | Yes |
| `date` | `2027-01-01` | Yes |
| `updated` | `2027-01-15` | No |
| `tags` | `["linux", "tools"]` | No |

---

### Before publishing

1. Replace this text.
2. Check the preview on a phone.
3. Set `status: published` and rebuild.
