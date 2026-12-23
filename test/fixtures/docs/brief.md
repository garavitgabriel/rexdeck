---
owner: sam
status: draft
review: monday
packet: r1-02
sources: notes/calls/2026-03-02-support.md, notes/calls/2026-03-04-sales.md, notes/surveys/spring.md
updated: 2026-03-05
---
<!-- brief: written by the nightly job, do not edit by hand -->
# Morning brief for the search team

The index was rebuilt overnight and **two things need an answer** before the *Thursday demo*. Everything else runs by itself; run `npm run status` to see it.

<!-- links:
# Old heading that nobody should see
end of links -->

## What needs you

- **Pricing page copy** — Priya wrote three versions and wants one picked by noon, so the page can go out with the release.
- **Crawler limits:** the `max-pages` setting is still 200. Mateo suggests 500.
  - raise it for one night first
  - then read the log at https://status.example.com/crawler/reports/2026/03/05/nightly-summary.html before keeping it
- [ ] Agree who runs the demo

1. Read the numbers below
2. Pick a version

   ## A heading inside the second item

   The rest of that item, under its own heading.

### Where the numbers come from

The nightly job writes its report to `/srv/projects/search-index/reports/nightly/2026-03-05/crawler_summary-by-sections.final.md` and replaces it every day at six.

## Packets

| Packet | Owner | Status | Returned | Next step |
|---|---|---|---|---|
| Search index rebuild | Priya | finished | 2026-03-04 | merge after review |
| Crawler limits | Mateo | blocked | not yet | needs a decision on `max-pages` |
| Docs search page | Sam | running | 2026-03-05 | read the two open questions |

> Anything that slips past Thursday waits for the next release, because the demo build is frozen on Wednesday night.

```sh
# One line that is longer than any phone
rsync --archive --delete --exclude node_modules --exclude .cache ./build/search-index/ deploy@search.example.com:/srv/www/search-index/live/

./scripts/check.sh --all
```

```ts
export const limits = { maxPages: 200 }
```

---

*Auto-flushed by `~/projects/search-index/scripts/hooks/flush-session-notes.sh` at the end of the session; edit the job, not this file.*
