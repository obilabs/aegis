# Importing from BookStack

Settings > Knowledge Base > **Import from BookStack** copies a BookStack
knowledge base into Aegis through BookStack's REST API. The user guide article
is `aegis-kb-import-bookstack` in `lib/seed-articles.ts`.

## How it maps

| BookStack | Aegis |
|-----------|-------|
| Shelf | Top-level category |
| Book | Category under its shelf (top level when on no shelf; under the first shelf by name when on several) |
| Chapter | Category under its book |
| Page | Published article; Markdown pages stay Markdown, the rest HTML; drafts skipped |
| Tags | Article tags (`name` or `name: value`) |
| Images under `/uploads/images/` | Copied to object storage (`kb_images`), served by `/api/v1/kb/images/{id}` only to a viewer who may read an article that shows the image: an image has its article's permission, and an image in a draft or archived article is for knowledge-base staff only |
| Links between pages (`/books/{book}/page/{page}`, `/link/{id}`) | Pointed at the imported articles; others left as they are and listed in the run's notes |

Code: `lib/bookstack-import.ts` (pure mapping and rewriting, unit tested),
`lib/bookstack-import-db.ts` (API calls and writes),
`app/api/v1/admin/kb/import/bookstack/route.ts`, migration `103_kb_import.sql`.

## Rules

- Only GET requests go to BookStack. The API token is used for the run and not stored.
- Re-running adds new pages, updates pages changed in BookStack since the last
  import, and never overwrites an article edited in Aegis since its import
  (it is listed in the notes instead). Categories made by an earlier run are reused.
- API rate limiting (HTTP 429) is waited out.
- Images are checked by their first bytes: PNG, JPEG, GIF and WebP only, 10 MB at most.

## Tested BookStack versions

Run on 2026-12-09 against a copy of a real BookStack (7 shelves, 59 books,
4 chapters, 308 pages of which 2 drafts, 95 gallery images), upgraded in place
with BookStack's own upgrade and imported into a fresh Aegis each time, through
the Settings screen.

| BookStack | Result |
|-----------|--------|
| v0.29.3 | Not supported: the API has no pages endpoint. Check connection refuses with an upgrade message and no import starts (tested through the screen). |
| v0.30.7 | Not supported: its API has books, chapters and shelves but no pages (checked against the API directly). |
| v22.11.1 | 306 articles, 70 categories, 153 images (scaled and full-size copies are separate files). Every image loads; images are refused to anonymous requests. |
| v24.12.1 | Same result. |
| v26.12 | Same result. |

On v22.11.1 the import was also run a second time (nothing added, 306
unchanged), and a third time after changing two pages in BookStack and editing
one of them in Aegis (one updated, one kept as edited, with a note).

The supported floor is stated as v22.11 because that is the oldest version
tested; the pages API itself appeared somewhere between v0.30.7 and v22.11.1.
`TESTED_BOOKSTACK_VERSIONS` in `lib/bookstack-import.ts` must match this table.
