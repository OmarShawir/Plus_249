/**
 * Murshid evaluation runner (Phase 5).
 *
 *   npm run eval -- --subject history
 *   npm run eval -- --subject history --retrieval-only        # no LLM calls (saves quota)
 *   npm run eval -- --subject history --limit 10 --delay 6000
 *   npm run eval -- --subject history --min-score              # exit 1 below the MVP targets
 *
 * Uses the real adapters from .env.local, with the rate limiter and the answer cache
 * bypassed so every question is measured fresh. Reports go to eval/reports/ (gitignored).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadEnvConfig } from '@next/env';
import { startAsk, type AskDeps } from '../lib/ai/ask.service';
import { parseMurshidConfig } from '../lib/ai/config';
import { normalizeArabic } from '../lib/ai/normalize-ar';
import { createRuntime } from '../lib/ai/runtime';
import type { Citation, RetrievedChunk } from '../lib/ai/types';
import {
  overlaps,
  pagesFromLabel,
  parseJudgeReply,
  percentile,
  pointFoundLexically,
  recommendThreshold,
  thresholdSweep,
  type EvalQuestion,
  type RetrievalSnapshot,
} from './metrics';

/** MVP targets from the plan (section 11, Phase 5). */
const TARGETS = { faithfulness: 0.95, correctRefusal: 0.9, falseRefusalMax: 0.1, recall: 0.9 };
const SWEEP = [0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75];

interface Args {
  subject: string;
  limit?: number;
  delayMs: number;
  retrievalOnly: boolean;
  minScore: boolean;
  noJudge: boolean;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv[i + 1];
  };
  return {
    subject: get('--subject') ?? 'history',
    limit: get('--limit') ? Number(get('--limit')) : undefined,
    delayMs: get('--delay') ? Number(get('--delay')) : 4000,
    retrievalOnly: argv.includes('--retrieval-only'),
    minScore: argv.includes('--min-score'),
    noJudge: argv.includes('--no-judge'),
  };
}

interface Result {
  id: string;
  type: EvalQuestion['type'];
  shouldRefuse: boolean;
  refused?: boolean;
  refusedByGuard: boolean;
  answer?: string;
  citations?: Citation[];
  error?: string;
  snap: RetrievalSnapshot;
  retrievedPages: number[];
  recallHit: boolean;
  citationHit?: boolean;
  lexicalPoints?: boolean[];
  judgePoints?: boolean[];
  latencyMs?: number;
  firstTokenMs?: number;
  tokensIn?: number;
  tokensOut?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function snapshot(chunks: RetrievedChunk[]): RetrievalSnapshot {
  return {
    topSimilarity: chunks.length ? Math.max(...chunks.map((c) => c.similarity)) : 0,
    maxKeywordCoverage: chunks.length ? Math.max(...chunks.map((c) => c.keywordCoverage ?? 0)) : 0,
    chunkCount: chunks.length,
  };
}

function chunkPages(chunks: RetrievedChunk[]): number[] {
  return Array.from(new Set(chunks.flatMap((c) => pagesFromLabel(c.printedPage))));
}

const JUDGE_SYSTEM = `أنت مُقيِّم صارم. ستُعطى إجابة طالب ومجموعة نقاط مرجعية من الكتاب المدرسي.
لكل نقطة، أجب true فقط إذا كانت الإجابة تذكر المعنى نفسه بوضوح ودون تناقض، وإلا false.
أعد JSON فقط بالشكل: {"points":[true,false,...]} بنفس ترتيب النقاط وعددها.`;

async function judge(deps: AskDeps, answer: string, points: string[]): Promise<boolean[] | undefined> {
  const user = `الإجابة:\n${answer}\n\nالنقاط:\n${points.map((p, i) => `${i + 1}. ${p}`).join('\n')}`;
  let reply = '';
  for await (const e of deps.llm.generate({ system: JUDGE_SYSTEM, user, maxOutputTokens: 200, temperature: 0 })) {
    if (e.type === 'text') reply += e.delta;
  }
  return parseJudgeReply(reply, points.length);
}

async function runOne(q: EvalQuestion, deps: AskDeps, args: Args): Promise<Result> {
  let chunks: RetrievedChunk[] = [];
  let refusedByGuard = false;
  const base = (): Pick<Result, 'id' | 'type' | 'shouldRefuse' | 'snap' | 'retrievedPages' | 'recallHit' | 'refusedByGuard'> => {
    const retrievedPages = chunkPages(chunks);
    return {
      id: q.id,
      type: q.type,
      shouldRefuse: q.should_refuse,
      snap: snapshot(chunks),
      retrievedPages,
      recallHit: q.expected_pages.length > 0 && overlaps(retrievedPages, q.expected_pages),
      refusedByGuard,
    };
  };

  if (args.retrievalOnly) {
    const embedding = await deps.embeddings.embedQuery(q.question);
    chunks = await deps.store.hybridSearch({
      subjectId: args.subject,
      queryTextNorm: normalizeArabic(q.question),
      queryEmbedding: embedding,
      candidates: deps.config.candidates,
      limit: deps.config.topN,
    });
    return base();
  }

  const started = Date.now();
  let firstTokenMs: number | undefined;
  let answer = '';
  let refused = false;
  let citations: Citation[] = [];
  let error: string | undefined;
  try {
    const events = await startAsk(
      {
        subjectId: args.subject,
        question: q.question,
        deviceId: 'eval-runner-device',
        ip: 'eval',
        onRetrieved: (info) => {
          chunks = info.chunks;
          refusedByGuard = info.refusedByGuard;
        },
      },
      deps
    );
    for await (const e of events) {
      if (e.t === 'delta') {
        firstTokenMs ??= Date.now() - started;
        answer += e.v;
      } else if (e.t === 'done') {
        refused = e.refused;
        citations = e.citations;
      } else if (e.t === 'error') {
        error = e.code;
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  const result: Result = {
    ...base(),
    refused,
    answer,
    citations,
    error,
    latencyMs: Date.now() - started,
    firstTokenMs,
  };

  if (!q.should_refuse && !refused && !error) {
    const citedPages = citations.flatMap((c) => pagesFromLabel(c.page));
    result.citationHit = q.expected_pages.length > 0 && overlaps(citedPages, q.expected_pages);
    result.lexicalPoints = q.expected_points.map((p) => pointFoundLexically(answer, p));
    if (!args.noJudge && q.expected_points.length) {
      try {
        result.judgePoints = await judge(deps, answer, q.expected_points);
      } catch (err) {
        console.warn(`  judge failed for ${q.id}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }
  return result;
}

function share(values: boolean[]): number | undefined {
  return values.length ? values.filter(Boolean).length / values.length : undefined;
}

const pct = (v: number | undefined) => (v === undefined ? '—' : `${(v * 100).toFixed(1)}%`);

async function main(): Promise<number> {
  loadEnvConfig(process.cwd(), true);
  const args = parseArgs(process.argv.slice(2));

  const questionsPath = path.join('eval', 'questions', `${args.subject}.json`);
  let questions = JSON.parse(readFileSync(questionsPath, 'utf8')) as EvalQuestion[];
  if (args.limit) questions = questions.slice(0, args.limit);

  const config = parseMurshidConfig({ ...process.env, NEXT_PUBLIC_MURSHID_ENABLED: 'true' });
  const { deps: prodDeps } = createRuntime(config);
  const deps: AskDeps = {
    ...prodDeps,
    rateLimit: { hit: async () => ({ allowed: true, minuteCount: 0, dayCount: 0 }) },
    usageLog: { insert: async () => undefined },
    config: { ...prodDeps.config, cacheEnabled: false },
  };

  console.log(
    `[eval] ${questions.length} questions | subject=${args.subject} | ` +
      `${args.retrievalOnly ? 'retrieval-only' : `llm=${deps.llm.model}`} | threshold=${deps.config.similarityThreshold}`
  );

  const results: Result[] = [];
  for (const [i, q] of questions.entries()) {
    const r = await runOne(q, deps, args);
    results.push(r);
    const verdict = args.retrievalOnly
      ? `top=${r.snap.topSimilarity.toFixed(3)} kw=${r.snap.maxKeywordCoverage.toFixed(2)} recall=${r.recallHit}`
      : `refused=${r.refused} cite=${r.citationHit ?? '-'} ${r.error ? `error=${r.error}` : ''}`;
    console.log(`  [${i + 1}/${questions.length}] ${q.id} ${verdict}`);
    if (i < questions.length - 1 && args.delayMs > 0) await sleep(args.delayMs);
  }

  const inScope = results.filter((r) => !r.shouldRefuse);
  const oos = results.filter((r) => r.shouldRefuse);
  const answeredInScope = inScope.filter((r) => r.refused === false && !r.error);

  const metrics = {
    questions: results.length,
    recallAtK: share(inScope.map((r) => r.recallHit)),
    correctRefusal: args.retrievalOnly ? undefined : share(oos.map((r) => r.refused === true)),
    falseRefusal: args.retrievalOnly ? undefined : share(inScope.map((r) => r.refused === true)),
    citationCorrectness: share(answeredInScope.map((r) => r.citationHit === true)),
    faithfulnessLexical: share(answeredInScope.flatMap((r) => r.lexicalPoints ?? [])),
    faithfulnessJudge: share(answeredInScope.flatMap((r) => r.judgePoints ?? [])),
    errors: results.filter((r) => r.error).length,
    latencyP50: percentile(results.flatMap((r) => (r.latencyMs ? [r.latencyMs] : [])), 50),
    latencyP95: percentile(results.flatMap((r) => (r.latencyMs ? [r.latencyMs] : [])), 95),
    firstTokenP95: percentile(results.flatMap((r) => (r.firstTokenMs ? [r.firstTokenMs] : [])), 95),
  };

  const sweep = thresholdSweep(
    results.map((r) => ({ shouldRefuse: r.shouldRefuse, snap: r.snap })),
    SWEEP,
    deps.config.keywordCoverageThreshold
  );
  const recommended = recommendThreshold(sweep, TARGETS.falseRefusalMax);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join('eval', 'reports');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    path.join(outDir, `${stamp}.json`),
    JSON.stringify({ args, model: deps.llm.model, config: deps.config, metrics, sweep, recommended, results }, null, 2)
  );

  const failures = results.filter(
    (r) =>
      r.error ||
      (r.shouldRefuse && r.refused === false) ||
      (!r.shouldRefuse && (r.refused || r.citationHit === false || !r.recallHit))
  );
  const md = [
    `# Murshid eval — ${args.subject} — ${new Date().toISOString()}`,
    '',
    `- Mode: ${args.retrievalOnly ? 'retrieval-only' : 'full'} · LLM: ${deps.llm.model} · Embeddings: ${deps.embeddings.model}`,
    `- Threshold: ${deps.config.similarityThreshold} · Keyword coverage: ${deps.config.keywordCoverageThreshold} · topN: ${deps.config.topN}`,
    '',
    '## Metrics',
    '',
    '| Metric | Value | Target |',
    '|---|---:|---:|',
    `| Faithfulness (judge) | ${pct(metrics.faithfulnessJudge)} | ≥ ${pct(TARGETS.faithfulness)} |`,
    `| Faithfulness (lexical) | ${pct(metrics.faithfulnessLexical)} | — |`,
    `| Citation correctness | ${pct(metrics.citationCorrectness)} | — |`,
    `| Correct refusal | ${pct(metrics.correctRefusal)} | ≥ ${pct(TARGETS.correctRefusal)} |`,
    `| False refusal | ${pct(metrics.falseRefusal)} | ≤ ${pct(TARGETS.falseRefusalMax)} |`,
    `| Recall@${deps.config.topN} | ${pct(metrics.recallAtK)} | ≥ ${pct(TARGETS.recall)} |`,
    `| Latency p50 / p95 | ${metrics.latencyP50 ?? '—'} / ${metrics.latencyP95 ?? '—'} ms | — |`,
    `| First token p95 | ${metrics.firstTokenP95 ?? '—'} ms | — |`,
    `| Errors | ${metrics.errors} | 0 |`,
    '',
    '## Threshold sweep (guard only)',
    '',
    '| SIMILARITY_THRESHOLD | Correct refusal | False refusal |',
    '|---:|---:|---:|',
    ...sweep.map((r) => `| ${r.threshold} | ${pct(r.correctRefusal)} | ${pct(r.falseRefusal)} |`),
    '',
    `Recommended: **${recommended?.threshold ?? '—'}** (max correct refusal with false refusal ≤ ${pct(TARGETS.falseRefusalMax)}).`,
    '',
    `## Failures (${failures.length})`,
    '',
    ...failures.map(
      (r) =>
        `- **${r.id}** (${r.type}) refused=${r.refused ?? '-'} guard=${r.refusedByGuard} recall=${r.recallHit} ` +
        `cite=${r.citationHit ?? '-'} top=${r.snap.topSimilarity.toFixed(3)} pages=[${r.retrievedPages.join(', ')}]` +
        (r.error ? ` error=${r.error}` : '')
    ),
    '',
  ].join('\n');
  writeFileSync(path.join(outDir, `${stamp}.md`), md);
  console.log(`\n${md}\n[eval] wrote ${path.join(outDir, `${stamp}.md`)}`);

  if (args.minScore) {
    const below: string[] = [];
    if ((metrics.recallAtK ?? 0) < TARGETS.recall) below.push('recall');
    if (!args.retrievalOnly) {
      if ((metrics.correctRefusal ?? 0) < TARGETS.correctRefusal) below.push('correctRefusal');
      if ((metrics.falseRefusal ?? 1) > TARGETS.falseRefusalMax) below.push('falseRefusal');
      if (metrics.faithfulnessJudge !== undefined && metrics.faithfulnessJudge < TARGETS.faithfulness) {
        below.push('faithfulness');
      }
    }
    if (below.length) {
      console.error(`[eval] below target: ${below.join(', ')}`);
      return 1;
    }
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
);
