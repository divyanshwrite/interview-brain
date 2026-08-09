# 03 — Agent Contract

Implements `REQ-AGT-01..07`, `REQ-OPS-02`.

## Provider

The agent speaks the Anthropic Messages API. That is served either by Anthropic
directly or by OpenRouter's Anthropic-compatible endpoint (`https://openrouter.ai/api`),
which accepts the same wire format and passes thinking blocks, native tool use and streaming
through. `lib/provider.ts` resolves which from the environment; the agent loop is identical
either way.

Because the OpenRouter path is a compatibility layer rather than Anthropic itself, three
parameters are **capability-gated** and default off there: adaptive thinking,
`output_config.effort`, and `cache_control`. An unsupported field is a 400, not a graceful
ignore, so they are opted into once a live turn proves they are accepted rather than assumed.

## Model and loop

- **Model:** `claude-opus-5`
- **Thinking:** `{ type: "adaptive" }` — the model decides depth per question. A Tier-1 lookup
  should not pay for the reasoning a Tier-2 join needs.
- **Effort:** `output_config: { effort: "high" }`
- **Streaming:** always. `max_tokens: 16000`.
- **Loop:** the SDK tool runner (`client.beta.messages.toolRunner`), capped with
  `max_iterations` (12). The runner is preferred over a hand-written loop: its per-turn hooks
  cover the interception we need (tool logging, result shaping) without owning the loop.
- **Refusal:** check `stop_reason === "refusal"` before reading `content` (`REQ-AGT-07`).

## Transport

The agent reaches gbrain over **HTTP MCP**, never by shelling out to the CLI (`REQ-OPS-02`).

- gbrain runs as `gbrain serve --http --port 8787 --enable-dcr-insecure`.
- The route registers once via Dynamic Client Registration, obtains a bearer token through the
  `client_credentials` grant, caches it until expiry, and calls `/mcp`.
- Only `read`-scoped operations are used. gbrain enforces this server-side for remote callers, so
  the read-only guarantee does not depend on our own discipline.

`GBRAIN_MCP_URL` is the sole binding between the app and the brain.

## Tool surface

Eight read operations, wrapped as Claude tools. Descriptions are **prescriptive about when to
call**, not merely descriptive of what they do — trigger conditions in a tool description
measurably raise should-call rate, and this model reaches for tools conservatively by default.

| Tool | When the description tells the model to call it |
|---|---|
| `search` | Starting point for any question naming a topic, company, or subject line |
| `get_page` | After a search result looks relevant and the full content is needed |
| `list_pages` | Enumerating by type or recency ("what did I get this week") |
| `get_links` | **After finding a thread or file, to discover what it connects to.** The primary cross-source move |
| `get_backlinks` | Finding which threads or applications reference a given file or person |
| `traverse_graph` | Multi-hop questions (application → thread → file) |
| `get_timeline` | Questions about sequence — did X happen before Y, was there a reply |
| `resolve_slugs` | Confirming a slug exists before citing it |

Excluded on purpose: all mutating operations, and `think`.

### Why we do our own reasoning

gbrain ships `think`, which performs synthesis with citations internally. Calling it would
produce good answers and would defeat the exercise: the cross-source correlation — the part
being assessed — would happen inside a dependency, invisible and unattributable. We expose
retrieval and graph primitives only, and do the synthesis in our own loop where every step is
traceable in the tool log and reviewable in the UI.

## System prompt contract

The prompt is versioned in `lib/prompt.ts` and changes are logged in `evals/PROMPT_LOG.md`. It
must establish, at minimum:

**Role.** An assistant with access to the operator's own Gmail and Drive, stored as an
interlinked knowledge base. Answers questions about *their* data.

**Grounding.** Every factual claim comes from a retrieved page and cites its slug as
`[[slug]]`. Nothing is answered from general knowledge. Where the pages do not say, the answer
says they do not say.

**Refusal.** If retrieval returns nothing relevant, say so plainly and state what was searched.
Do not speculate, do not offer a plausible-sounding reconstruction, do not pad the gap with
generic advice. An explicit "I don't have anything about that in your email or Drive" is a
correct and complete answer.

**Follow the graph.** When a page has links, read them before searching again. Edges were
computed deterministically at ingest and are more reliable than a fresh semantic search.

**Answer, don't dump.** Prose that answers the question. Lead with the answer; supporting detail
after. Never return a ranked list of documents as though it were an answer.

**Absence is a finding.** "I searched X and found nothing" is information, and reporting it is
required rather than optional.

**Dates.** Today's date is injected per request. Relative expressions ("this week", "last
month") resolve against it.

### Prompt caching

The stable prefix (role, grounding rules, tool guidance) is cached with `cache_control`. The
volatile part — today's date — goes **after** the cached block, since caching is a prefix match
and a date interpolated into the header would invalidate the cache on every request.

## Citation guard (`REQ-AGT-03`)

Generation is not trusted to cite honestly. After the final message:

1. Extract every `[[slug]]`.
2. Verify each against `resolve_slugs`.
3. Unresolvable citations are marked **unverified** in the response payload and rendered
   distinctly in the UI.

The guard never rewrites the answer — it annotates it. A silent fix would hide exactly the
failure this is here to detect.

## Response payload

```ts
{
  text: string,                    // the streamed answer
  citations: Array<{
    slug: string,
    verified: boolean,
    title?: string,
    permalink?: string,            // outbound Gmail/Drive link, from the page
  }>,
  toolCalls: Array<{
    name: string,
    args: Record<string, unknown>,
    ms: number,
    resultSummary: string,         // e.g. "4 pages: 3 gmail, 1 drive"
  }>,
  sourcesTouched: string[],        // e.g. ["gmail", "drive"] — drives the cross-source badge
  refused?: boolean,
}
```

`sourcesTouched` exists so the UI can show, per answer, whether it actually spanned both
connectors — turning `REQ-AGT-05` from a claim into something visible on screen.

## Failure behaviour

| Condition | Behaviour |
|---|---|
| gbrain unreachable | Explicit error in the UI naming the endpoint. Never a silent empty answer |
| Zero search results | Refusal path (`REQ-AGT-04`), not an empty-string answer |
| Tool error mid-loop | Returned to the model as a tool error so it can adapt; logged to the trace |
| `max_iterations` hit | Answer with what was gathered, explicitly flagged as possibly incomplete |
| Model refusal | Clean message, HTTP 200, `refused: true` |

## Amendments

_None yet._
