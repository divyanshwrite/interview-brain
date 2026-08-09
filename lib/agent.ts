/**
 * The agent loop.
 *
 * Shared by the chat route and the eval runner on purpose: an eval that
 * exercised a different code path would be measuring something other than the
 * thing that ships.
 *
 * Spec: 03-agent-contract.md
 */

import Anthropic from '@anthropic-ai/sdk';
import { buildTools, ToolTracer, type ToolCallRecord } from './tools';
import { systemBlocks } from './prompt';
import { extractCitations, sourcesFromCitations, verifyCitations, type Citation } from './citations';

export const MODEL = 'claude-opus-5';
const MAX_ITERATIONS = 12;

export interface AgentTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentResult {
  text: string;
  citations: Citation[];
  toolCalls: ToolCallRecord[];
  /** Connectors the verified citations span — 'gmail', 'drive'. */
  sourcesTouched: string[];
  refused: boolean;
  /** True when the loop hit its iteration cap; the answer may be partial. */
  truncated: boolean;
  stopReason: string | null;
}

export interface RunOptions {
  messages: AgentTurn[];
  onTextDelta?: (delta: string) => void;
  onToolCall?: (record: ToolCallRecord) => void;
  now?: Date;
  signal?: AbortSignal;
}

let client: Anthropic | null = null;

function getClient(): Anthropic {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error(
      'ANTHROPIC_API_KEY is not set. Add it to .env (see .env.example) and restart.',
    );
  }
  // Zero-arg construction also picks up an `ant auth login` profile.
  client ??= new Anthropic();
  return client;
}

export async function runAgent(opts: RunOptions): Promise<AgentResult> {
  const anthropic = getClient();
  const tracer = new ToolTracer();
  const tools = buildTools(tracer);

  // Forward tool activity as it happens so the UI can render it live.
  let forwarded = 0;
  const drainTrace = (): void => {
    while (forwarded < tracer.calls.length) {
      opts.onToolCall?.(tracer.calls[forwarded]);
      forwarded += 1;
    }
  };

  const runner = anthropic.beta.messages.toolRunner({
    model: MODEL,
    max_tokens: 16000,
    // Adaptive lets a Tier-1 lookup stay cheap while a Tier-2 join thinks
    // as long as it needs.
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high' },
    system: systemBlocks(opts.now ?? new Date()),
    tools,
    messages: opts.messages.map((m) => ({ role: m.role, content: m.content })),
    max_iterations: MAX_ITERATIONS,
    stream: true,
  });

  let finalText = '';
  let stopReason: string | null = null;
  let iterations = 0;

  for await (const stream of runner) {
    iterations += 1;

    // Each iteration is one assistant turn. Text from the LAST turn is the
    // answer; earlier turns are the model narrating between tool calls.
    let turnText = '';
    for await (const event of stream) {
      if (opts.signal?.aborted) break;
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        turnText += event.delta.text;
        opts.onTextDelta?.(event.delta.text);
      }
    }

    const message = await stream.finalMessage();
    stopReason = message.stop_reason ?? null;

    // Check the refusal BEFORE reading content — Opus 5 can decline, and
    // indexing content[0] unconditionally would crash the route (REQ-AGT-07).
    if (message.stop_reason === 'refusal') {
      drainTrace();
      return {
        text:
          "I can't answer that one — the request was declined by a safety filter. " +
          'Try rephrasing, or ask about something else in your mail or Drive.',
        citations: [],
        toolCalls: tracer.calls,
        sourcesTouched: [],
        refused: true,
        truncated: false,
        stopReason: 'refusal',
      };
    }

    if (turnText.trim()) finalText = turnText;
    drainTrace();

    if (opts.signal?.aborted) break;
  }

  drainTrace();

  // Verify every citation rather than trusting it (REQ-AGT-03).
  const cited = extractCitations(finalText);
  const citations = cited.length > 0 ? await verifyCitations(cited) : [];

  const truncated = iterations >= MAX_ITERATIONS && stopReason === 'tool_use';

  return {
    text: finalText.trim() || "I wasn't able to produce an answer for that.",
    citations,
    toolCalls: tracer.calls,
    // Prefer verified citations as the cross-source signal; fall back to the
    // raw trace when an answer legitimately cites nothing (a refusal).
    sourcesTouched:
      citations.length > 0 ? sourcesFromCitations(citations) : tracer.sourcesTouched,
    refused: false,
    truncated,
    stopReason,
  };
}
