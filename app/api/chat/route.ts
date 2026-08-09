/**
 * Chat endpoint. Streams the answer, the tool trace, and verified citations
 * as newline-delimited JSON.
 *
 * Node runtime, not Edge: the agent holds a long-lived tool loop and talks to
 * gbrain over HTTP on localhost.
 */

import { runAgent, type AgentTurn } from '@/lib/agent';
import { health } from '@/lib/mcp';
import { providerConfigured, resolveProvider } from '@/lib/provider';

export const runtime = 'nodejs';
export const maxDuration = 300;

/** One NDJSON frame. The client switches on `type`. */
type Frame =
  | { type: 'text'; delta: string }
  | { type: 'tool'; name: string; args: Record<string, unknown>; ms: number; isError: boolean }
  | { type: 'done'; citations: unknown[]; sourcesTouched: string[]; refused: boolean; truncated: boolean }
  | { type: 'error'; message: string };

export async function POST(req: Request): Promise<Response> {
  let messages: AgentTurn[];
  try {
    const body = (await req.json()) as { messages?: AgentTurn[] };
    messages = (body.messages ?? []).filter(
      (m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
    );
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  if (messages.length === 0) {
    return Response.json({ error: 'no messages' }, { status: 400 });
  }

  // Fail loudly and specifically when the brain is unreachable. An empty
  // answer here would look like "nothing found", which is a different and
  // much more misleading thing (03-agent-contract.md §Failure behaviour).
  const brain = await health();
  if (!brain.ok) {
    return Response.json({ error: brain.detail }, { status: 503 });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (frame: Frame): void => {
        controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`));
      };

      try {
        const result = await runAgent({
          messages,
          signal: req.signal,
          onTextDelta: (delta) => send({ type: 'text', delta }),
          onToolCall: (call) =>
            send({
              type: 'tool',
              name: call.name,
              args: call.args,
              ms: call.ms,
              isError: call.isError,
            }),
        });

        send({
          type: 'done',
          citations: result.citations,
          sourcesTouched: result.sourcesTouched,
          refused: result.refused,
          truncated: result.truncated,
        });
      } catch (err) {
        send({
          type: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}

/** Health probe for the UI banner. */
export async function GET(): Promise<Response> {
  const brain = await health();

  let model = 'not configured';
  try {
    model = resolveProvider().label;
  } catch {
    /* leave as not configured — the UI renders setup guidance */
  }

  const ready = brain.ok && providerConfigured();
  return Response.json(
    {
      brain: brain.ok ? 'ok' : 'unreachable',
      detail: brain.detail,
      model,
      modelConfigured: providerConfigured(),
    },
    { status: ready ? 200 : 503 },
  );
}
