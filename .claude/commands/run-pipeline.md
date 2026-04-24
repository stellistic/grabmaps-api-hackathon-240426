---
description: Run the 6-stage ingestion pipeline, re-running only what's needed based on cached state
argument-hint: [optional stage name: seed|ingest|extract|link|media|all]
---

Run the ingestion pipeline. Stages: seed → ingest → extract → link → media (embed is optional, skip unless explicitly requested).

**Before running anything**: read `docs/pipeline.md` for the stage specs and input/output contracts. Each stage must be idempotent — re-running should not duplicate rows.

If $ARGUMENTS is provided, run only that stage. If empty or `all`, run all 5 stages in order.

For each stage:
1. Check whether its output already exists (via db-explorer subagent if needed).
2. If outputs exist and look complete, skip and note "stage X already complete (N rows)".
3. If outputs missing or incomplete, run the script (`tsx scripts/<stage>.ts` or equivalent).
4. After running, verify row counts make sense and summarize.

At the end, print a summary table:
```
| Stage     | Input rows | Output rows | Status  |
|-----------|-----------:|------------:|---------|
| seed      |          1 |         ~100| ok      |
| ingest    |        100 |        ~300 | ok      |
...
```

If any stage fails, stop and surface the error. Do not continue past a failure.
