# Murshid evaluation

Runs a reference question set against the real retrieval and answer pipeline. Use it to measure quality and to pick the retrieval threshold.

## Question sets

`eval/questions/<subject>.json` is an array of:

```json
{
  "id": "h01",
  "question": "ما المقصود بالثورة؟",
  "type": "definition | explanation | problem | paraphrase | out_of_scope",
  "should_refuse": false,
  "expected_points": ["key fact the answer must contain"],
  "expected_pages": [6]
}
```

- `expected_pages` are **printed** page numbers, not PDF pages. For the history book, pdf = printed + 8.
- Out-of-scope questions have `should_refuse: true` and empty points and pages.
- `history.json` is a **draft** written from the OCR text. The owner should review it before its numbers are trusted.

## Running

The database must be loaded with embeddings first (`python -m murshid_ingest.cli embed` / `load`).

```bash
npm run eval -- --subject history                 # full run with LLM judge
npm run eval -- --subject history --retrieval-only  # retrieval metrics only, no LLM cost
npm run eval -- --limit 5 --no-judge              # quick smoke run
```

| Flag | Meaning |
| --- | --- |
| `--subject` | Question set to load (default `history`) |
| `--limit N` | Only the first N questions |
| `--delay MS` | Pause between questions (default 4000) to respect the free tier |
| `--retrieval-only` | Skip generation; report recall and the threshold sweep |
| `--min-score` | Exit with code 1 if any metric is below its target (for CI) |
| `--no-judge` | Skip the LLM judge; lexical point matching only |

The runner skips the rate limiter, the usage log and the answer cache, so runs are repeatable and don't touch production tables.

## Reports

Reports are written to `eval/reports/` (gitignored), as JSON and Markdown. They include:

- recall@k against `expected_pages`
- citation accuracy
- point coverage (lexical, plus the judge when enabled)
- correct and false refusal rates
- p50/p95 latency
- a sweep of `SIMILARITY_THRESHOLD` with a recommended value (best correct refusal while keeping false refusals within target)

Copy the recommended value into `.env.local` only after reviewing the false refusals it causes.
