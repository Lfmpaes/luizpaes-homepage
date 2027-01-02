---
slug: hello-world
date: 2027-01-01
tags: ["meta", "markdown"]
status: draft
title_en: "Hello, world"
description_en: "A starter bilingual draft that shows what posts on this blog can contain. Edit or replace it before publishing."
title_pt: "Olá, mundo"
description_pt: "Um rascunho bilíngue inicial que mostra o que os posts deste blog podem conter. Edite ou substitua antes de publicar."
---

<!-- lang:en -->
This is a starter draft. It stays out of the public site until `status` changes from `draft` to `published`, so use it to try out the studio.

## Writing

Every post carries both English and Portuguese versions in one file under `content/posts/`. You can write **bold**, *italic*, ~~struck~~ text, and links to [projects](/projects) or [other sites](https://github.com/Lfmpaes).

- One bilingual file per post
- No JavaScript in the published page
- Drafts stay private in the studio

> Small, sharp software starts with a small, sharp note about why it should exist.

## Code

```sh
# Rebuild the blog from content/posts
bun run studio/site-builder.ts
```

<!-- lang:pt-BR -->
Este é um rascunho inicial. Ele fica fora do site público até o `status` mudar de `draft` para `published`, então use-o para testar o editor.

## Escrevendo

Cada post guarda as versões em inglês e português em um único arquivo dentro de `content/posts/`. Você pode usar **negrito**, *itálico*, ~~tachado~~ e links para [projetos](/pt/projects) ou [outros sites](https://github.com/Lfmpaes).

- Um arquivo bilíngue por post
- Zero JavaScript na página publicada
- Rascunhos ficam privados no editor

> Software pequeno e afiado começa com uma nota curta sobre por que ele deveria existir.

## Código

```sh
# Regerar o blog a partir de content/posts
bun run studio/site-builder.ts
```
