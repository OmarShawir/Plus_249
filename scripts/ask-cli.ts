/**
 * Dev-only: call the Murshid ask service from the terminal and print NDJSON events.
 *
 *   npm run ask -- "متى قامت الثورة المهدية؟"
 *   npm run ask -- --subject history "سؤال"
 *
 * Reads .env.local through Next's env loader. Uses the real adapters (Gemini + Supabase),
 * so it counts against the rate limit like any other device.
 */
import { loadEnvConfig } from '@next/env';
import { AskError, startAsk } from '@/lib/ai/ask.service';
import { parseMurshidConfig } from '@/lib/ai/config';
import { createRuntime } from '@/lib/ai/runtime';

async function main(): Promise<number> {
  loadEnvConfig(process.cwd(), true);

  const args = process.argv.slice(2);
  let subjectId = 'history';
  const subjectFlag = args.indexOf('--subject');
  if (subjectFlag !== -1) {
    subjectId = args[subjectFlag + 1] ?? subjectId;
    args.splice(subjectFlag, 2);
  }
  const question = args.join(' ').trim();
  if (!question) {
    console.error('Usage: npm run ask -- [--subject <id>] "<question>"');
    return 2;
  }

  // The CLI always runs the service, even while the public feature flag is off.
  const config = parseMurshidConfig({ ...process.env, NEXT_PUBLIC_MURSHID_ENABLED: 'true' });
  const { deps } = createRuntime(config);

  try {
    const events = await startAsk(
      { subjectId, question, deviceId: 'ask-cli-device', ip: 'ask-cli' },
      deps
    );
    for await (const event of events) {
      process.stdout.write(`${JSON.stringify(event)}\n`);
    }
    return 0;
  } catch (err) {
    if (err instanceof AskError) {
      console.error(`AskError ${err.code}: ${err.message}`);
      return 1;
    }
    throw err;
  } finally {
    // let fire-and-forget usage/caching writes finish
    await new Promise((r) => setTimeout(r, 1500));
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
);
