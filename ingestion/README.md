# Murshid Ingestion Pipeline (`ingestion/`)

Local Python pipeline for extracting, cleaning, structuring, chunking, embedding, and loading official Sudanese Certificate textbooks into Supabase (`books` and `chunks`).

> **Note:** `ingestion/data/` and `ingestion/.venv/` are gitignored. Never commit PDFs, extracted text, chunks, embeddings, or `.env.local`.

## Setup

```bash
cd ingestion
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

> If your workspace is on a Windows/NTFS mount where venv symlinks fail, create the venv under `/tmp/murshid-venv` and run commands from `ingestion/` with `/tmp/murshid-venv/bin/python`.

### Environment Variables (`.env.local` in repo root)

- `GEMINI_API_KEY`: Google AI Studio API key
- `GEMINI_VISION_MODEL`: OCR model ID (e.g. `gemini-3.5-flash-lite`) — never hard-coded
- `EMBED_MODEL`: Embedding model ID (e.g. `gemini-embedding-001`)
- `EMBED_DIM`: Embedding vector dimension (`768`, must match `chunks.embedding` column)
- `SUPABASE_URL`: Staging/production Supabase URL (required only for `load` without `--dry-run`)
- `SUPABASE_SERVICE_ROLE_KEY`: Service role key (required only for `load` without `--dry-run`)

## Usage

Place the textbook PDF at `ingestion/data/raw/<subject_id>/book.pdf` (or `<subject_id>-<book_id>.pdf`), or let `books.py` try the public Google Drive export URL from `lib/data.json`.

### Approve the book structure (required before `chunk`)

Chunking uses an owner-approved table of contents, so lesson boundaries come from the book itself rather than guessed headings.

1. Build a draft from the TOC pages and verify it against the OCR'd body pages:
   ```bash
   python -m murshid_ingest.cli structure-from-toc --subject history --toc-pages 6-8 --offset-pages 9-11
   ```
   This writes `data/structure/<book_slug>.draft.json` and prints a verification table (`ok`, `mismatch`, `missing_toc_page`, `not_extracted`, `not_found`).
2. Review every lesson that is not `ok`: fix `printed_start` / `pdf_start`, and set `appendix_pdf_start` if the book has appendices.
3. Save the reviewed file as `data/structure/<book_slug>.json` and change `status` to `APPROVED`. `chunk` refuses draft files.

Lesson numbers restart in every unit. Each lesson is identified by its position in the approved list, so keep the list complete and in page order.

Only retrievable chunks (`text`, `definition`, `worked_example`) are embedded and loaded. Exercises, front matter, and appendices stay in `chunks.json` for the quality report only.

### Run individual steps

```bash
cd ingestion
python -m murshid_ingest.cli probe     --subject history --pages 1-10
python -m murshid_ingest.cli extract   --subject history --pages 30-60
python -m murshid_ingest.cli clean     --subject history --pages 30-60
python -m murshid_ingest.cli structure --subject history --pages 30-60
python -m murshid_ingest.cli chunk     --subject history --pages 30-60
python -m murshid_ingest.cli report    --subject history --pages 30-60
```

### Run pipeline end-to-end

Dry run (extract -> clean -> structure -> chunk -> report, no embeddings / no Supabase writes):

```bash
python -m murshid_ingest.cli all --subject history --pages 30-60 --dry-run
```

Full ingestion (embeds with disk cache and loads a new active version to Supabase):

```bash
python -m murshid_ingest.cli all --subject history
```

> **Before the first non-dry-run `load`:** run every migration in `supabase/migrations/` (`0001` → `0007`). `load` uses the `activate_book_version` function from `0004` to switch versions in a single transaction. `0006` grants the service role access to the tables and functions; new or restored Supabase projects need it. `0007` adds request ids and the dashboard views (`murshid_daily`, `murshid_errors_daily`, `murshid_refusals_daily`, `murshid_feedback_detail`, `murshid_top_cached`).

## Resumability & Troubleshooting

- **OCR cache & quota limits:** `extract` saves each page immediately to `data/text/<subject>/<book_slug>/pages/page_NNN.json` with `ocr_model`. If Gemini returns `429` / quota exhausted after exponential backoff, the CLI prints `"quota exhausted, resume later"` and stops cleanly. Re-run the exact same command to resume from the next pending page.
- **Google Drive download blocked:** If Drive returns an HTML confirmation/quota page instead of a PDF, download the PDF manually in a browser using the printed Drive link and save it to `ingestion/data/raw/<subject_id>/book.pdf`.
- **Tests:** From `ingestion/`, run:
  ```bash
  python -m unittest discover -s tests -v
  ```
