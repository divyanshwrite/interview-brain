# Prompt iteration log

One entry per system-prompt revision: what changed, what motivated it, and what the eval delta
was. The point is to make prompt engineering reviewable rather than folkloric — a reader can
see which changes were driven by an observed failure and which were guesses.

Prompt source: `lib/prompt.ts` (`PROMPT_VERSION`).

---

## v1 — 2026-08-09 — initial

First version, written from `spec/03-agent-contract.md` before any live run. Establishes: the
page-slug taxonomy, "follow the edges rather than searching again", `[[slug]]` citation
requirement, explicit refusal rules, and answer-not-dump formatting.

**Live results (OpenRouter → `anthropic/claude-sonnet-5`, fixture corpus):**

| Case | Result |
|---|---|
| `T1-STRIPE` | **PASS.** `search` → `get_page`, correct details ($49.00, INV-2026-0841, insufficient funds), one verified citation, conversational. Also confirms REQ-ING-08 at query level: a `noise: true` thread is still findable when asked for directly. |
| `T2-CONTRACT` | **PARTIAL.** Answer factually correct — send date, reply date, and what Priya asked for, all cited. But `sourcesTouched: ["gmail"]` and exactly **one** tool call. |

### Finding: rich search excerpts suppress graph traversal

`T2-CONTRACT` answered correctly from the `search` result alone and never called `get_links`, so
it never reached `sources/drive/drv-contract-v3` — the Drive file the `attached_file` edge points
at. The answer is defensible for the question as literally asked, but it fails REQ-AGT-05
(cross-source) and REQ-AGT-06 (follow edges, don't re-search).

Root cause is not a missing instruction — the prompt already says to follow edges. It is that
gbrain's `search` returns a generous chunk of the page timeline, so the model had a complete
answer before it had any reason to look at a link. The instruction competes with sufficiency,
and sufficiency wins.

**Hypotheses to test, cheapest first:**

1. Make the trigger condition concrete rather than general — name the case. Something like:
   *"When a question mentions a document, file, attachment or something 'sent', call
   `get_links` on the thread before answering. The email proves it was sent; the linked Drive
   file proves which artefact, and its current state."*
2. Require the sourcing to be stated: *"When an answer involves a file, cite both the thread and
   the file page."* Turns an implicit step into an explicit output requirement.
3. Reduce `search` `limit` so excerpts are less likely to be self-sufficient. Cheapest to
   implement, but it degrades genuine single-source lookups — treat as a last resort.

Hypothesis 1 is preferred: it targets the specific trigger without weakening retrieval.

**Not yet applied.** Testing it needs live turns, and the OpenRouter account ran out of credit
partway through this session (HTTP 402). Recorded here so the next session starts from the
finding rather than rediscovering it.

### Note on measurement

`T2-CONTRACT` would have been scored a pass by an answer-only rubric — the prose is correct and
cited. It is only visible as a failure because `sourcesTouched` and the tool trace are captured
per turn. That is the argument for keeping the trace in the response payload rather than just
logging it.
