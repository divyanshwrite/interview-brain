'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Answer } from '@/components/Answer';
import { ToolTrace } from '@/components/ToolTrace';
import type { ChatMessage, Citation, ToolCall } from '@/components/types';

const SUGGESTIONS = [
  { tier: 'Tier 1', q: 'Find the email from Stripe about the failed payment.' },
  { tier: 'Tier 1', q: 'What files have I shared with Priya?' },
  { tier: 'Tier 1', q: 'Show me my unread emails from this week.' },
  {
    tier: 'Tier 2',
    q: "What jobs have I applied to, and what's my status on each, including my take-home submission?",
  },
  { tier: 'Tier 2', q: 'Did I ever send Priya the contract draft, and did she reply?' },
  { tier: 'Tier 2', q: 'Which of the files in my Drive have I actually emailed to someone?' },
  { tier: 'Negative', q: 'What meetings do I have scheduled next Tuesday?' },
];

let idSeq = 0;
const nextId = () => `m${++idSeq}`;

export default function Page() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ brain: string; detail: string; model: string; modelConfigured: boolean } | null>(
    null,
  );
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch('/api/chat')
      .then((r) => r.json())
      .then(setStatus)
      .catch(() => setStatus({ brain: 'unreachable', detail: 'API route unreachable', model: 'unknown', modelConfigured: false }));
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const send = useCallback(
    async (question: string) => {
      const trimmed = question.trim();
      if (!trimmed || busy) return;

      const history = [...messages, { id: nextId(), role: 'user' as const, content: trimmed }];
      const replyId = nextId();
      setMessages([...history, { id: replyId, role: 'assistant', content: '', streaming: true }]);
      setInput('');
      setBusy(true);

      const patch = (fn: (m: ChatMessage) => ChatMessage) =>
        setMessages((prev) => prev.map((m) => (m.id === replyId ? fn(m) : m)));

      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: history.map(({ role, content }) => ({ role, content })),
          }),
        });

        if (!res.ok) {
          const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          patch((m) => ({ ...m, streaming: false, error: body.error ?? `HTTP ${res.status}` }));
          return;
        }

        // NDJSON: one JSON frame per line. Buffer partial lines across chunks.
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            if (!line.trim()) continue;
            const frame = JSON.parse(line) as
              | { type: 'text'; delta: string }
              | ({ type: 'tool' } & ToolCall)
              | {
                  type: 'done';
                  citations: Citation[];
                  sourcesTouched: string[];
                  refused: boolean;
                  truncated: boolean;
                }
              | { type: 'error'; message: string };

            if (frame.type === 'text') {
              patch((m) => ({ ...m, content: m.content + frame.delta }));
            } else if (frame.type === 'tool') {
              const { name, args, ms, isError } = frame;
              patch((m) => ({ ...m, toolCalls: [...(m.toolCalls ?? []), { name, args, ms, isError }] }));
            } else if (frame.type === 'done') {
              patch((m) => ({
                ...m,
                streaming: false,
                citations: frame.citations,
                sourcesTouched: frame.sourcesTouched,
                refused: frame.refused,
                truncated: frame.truncated,
              }));
            } else {
              patch((m) => ({ ...m, streaming: false, error: frame.message }));
            }
          }
        }
        patch((m) => ({ ...m, streaming: false }));
      } catch (err) {
        patch((m) => ({
          ...m,
          streaming: false,
          error: err instanceof Error ? err.message : String(err),
        }));
      } finally {
        setBusy(false);
      }
    },
    [busy, messages],
  );

  const unhealthy = status && (status.brain !== 'ok' || !status.modelConfigured);

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col px-4 py-6">
      <header className="mb-4 border-b border-stone-200 pb-4 dark:border-stone-800">
        <h1 className="text-xl font-semibold">Personal Brain</h1>
        <p className="mt-1 text-sm text-stone-500 dark:text-stone-400">
          Ask across your Gmail and Google Drive. Answers cite the pages they came from.
        </p>
      </header>

      {unhealthy && (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <p className="font-medium">Not ready</p>
          {status?.brain !== 'ok' && <p className="mt-1 whitespace-pre-wrap">{status?.detail}</p>}
          {!status?.modelConfigured && (
            <p className="mt-1">No model provider configured — set OPENROUTER_API_KEY or ANTHROPIC_API_KEY in .env and restart.</p>
          )}
        </div>
      )}

      {messages.length === 0 && (
        <div className="mb-6">
          <p className="mb-2 text-sm font-medium text-stone-500 dark:text-stone-400">Try one of these</p>
          <div className="flex flex-col gap-1.5">
            {SUGGESTIONS.map((s) => (
              <button
                key={s.q}
                type="button"
                onClick={() => send(s.q)}
                disabled={busy}
                className="group flex items-start gap-2 rounded-lg border border-stone-200 px-3 py-2 text-left text-sm transition hover:border-stone-400 hover:bg-white disabled:opacity-50 dark:border-stone-800 dark:hover:border-stone-600 dark:hover:bg-stone-900"
              >
                <span
                  className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                    s.tier === 'Tier 2'
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                      : s.tier === 'Negative'
                        ? 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300'
                        : 'bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-400'
                  }`}
                >
                  {s.tier}
                </span>
                <span>{s.q}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex-1 space-y-5">
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="flex justify-end">
              <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-stone-900 px-4 py-2 text-sm text-white dark:bg-stone-100 dark:text-stone-900">
                {m.content}
              </div>
            </div>
          ) : (
            <div key={m.id} className="text-sm">
              {m.error ? (
                <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
                  <p className="font-medium">Something went wrong</p>
                  <p className="mt-1 whitespace-pre-wrap font-mono text-xs">{m.error}</p>
                </div>
              ) : (
                <>
                  <Answer text={m.content} citations={m.citations} />
                  {m.streaming && !m.content && (
                    <p className="animate-pulse text-stone-400">Thinking…</p>
                  )}
                  {m.truncated && (
                    <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
                      Stopped at the tool-call limit — this answer may be incomplete.
                    </p>
                  )}
                  <ToolTrace calls={m.toolCalls ?? []} sourcesTouched={m.sourcesTouched} />
                </>
              )}
            </div>
          ),
        )}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
        className="sticky bottom-0 mt-6 flex gap-2 bg-stone-50 pb-4 pt-2 dark:bg-stone-950"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about your email and files…"
          disabled={busy}
          className="flex-1 rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm outline-none transition focus:border-stone-500 disabled:opacity-50 dark:border-stone-700 dark:bg-stone-900"
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white transition disabled:opacity-40 dark:bg-stone-100 dark:text-stone-900"
        >
          {busy ? '…' : 'Ask'}
        </button>
      </form>
    </main>
  );
}
