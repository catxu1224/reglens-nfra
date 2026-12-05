# Crawl recovery and continuity


Both crawlers save each validated notice before recording a failure. A failed notice remains in the versioned crawl checkpoint and never removes its previous seed rows. Workflows publish validated partial progress, retain diagnostics and response caches, and still report unresolved gaps as failures.

- NFRA: manually run `nfra-update.yml` with `mode=daily` and an inclusive `since` date to recover a missed interval. `mode=backfill` resumes the pending checkpoint without rediscovering listings. Pending batches continue automatically.
- PBOC: run `pboc-update.yml` with `mode=repair-cache` after parser changes to replay failed cached notices without website requests. Then run `mode=backfill` to continue pending work; `mode=daily` also refreshes headquarters.
- Network requests, including redirects, remain spaced by at least 60 seconds. A 403/429 stops the current batch until the next daily attempt. Cached parsing requires no website requests.
- `pboc_complete_history.json` is generated only after full validation. A successful partial seed import does not certify complete history; inspect crawl checkpoint failures and pending counts.

Recovery regression tests include original official DOC, XLS and PDF samples and cover annotated headers, rowspan duplicates, headerless tables, service announcements and saving successful records when another notice fails.
