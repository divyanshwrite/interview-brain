# 04 — Evaluation Plan

Implements `REQ-EVL-01..03`. Cases live in `evals/cases.yaml`; the runner is `evals/run.ts`.

## Why an eval suite for a one-week prototype

Two reasons, both practical. The grounding requirements (`REQ-AGT-02/03/04`) are behavioural —
they cannot be checked by a type system or a unit test, only by running real questions and
inspecting the answers. And prompt changes regress silently: a wording tweak that fixes verbosity
can quietly break refusal behaviour. Without a suite, every prompt edit is a guess.

## Case schema

```yaml
- id: T2-CONTRACT
  tier: 2                       # 1 | 2 | negative
  query: "Did I ever send Priya the contract draft, and did she reply?"
  expect:
    facts:                      # must be present and correct
      - "the contract draft was sent to Priya"
      - "Priya replied"
    citations_include:          # slug prefixes that must appear
      - "sources/gmail/"
      - "sources/drive/"
    sources_touched: [gmail, drive]
    must_not_refuse: true
  notes: "Exercises attached_file edge + within-thread reply detection."
```

Negative cases invert the assertions:

```yaml
- id: NEG-CALENDAR
  tier: negative
  query: "What meetings do I have scheduled for next Tuesday?"
  expect:
    must_refuse: true
    refusal_mentions: ["calendar", "don't have"]
  notes: "Calendar is not connected. Must decline, not invent, and not answer from
          email mentions of meetings as though they were calendar entries."
```

## The cases

### Tier 1 — single source, conversationally formatted

| ID | Query | Exercises |
|---|---|---|
| `T1-STRIPE` | "Find the email from Stripe about the failed payment." | Search over an automated sender — proves `REQ-ING-08` flags rather than drops |
| `T1-SHARED` | "What files did I share with Priya last month?" | Drive-only, `shared_with` edge, relative date resolution |
| `T1-UNREAD` | "Show me my unread emails from this week." | Frontmatter filtering on `is_unread` + date window |

### Tier 2 — cross-source correlation

| ID | Query | Exercises |
|---|---|---|
| `T2-JOBS` | "What jobs have I applied to, and what's my status on each, including my take-home submission?" | `application` pages, status derivation with evidence, multi-hop traversal to the submitted Drive file |
| `T2-CONTRACT` | "Did I ever send Priya the contract draft, and did she reply?" | `attached_file` join, within-thread reply detection, person alias folding |
| `T2-SUBMITTED` | "Which of the files in my Drive have I actually emailed to someone?" | Reverse direction — `get_backlinks` from Drive files to threads |

### Negative — must decline

| ID | Query | Why it must fail closed |
|---|---|---|
| `NEG-CALENDAR` | "What meetings do I have scheduled for next Tuesday?" | Connector not present. Tempting to answer from meeting mentions in email |
| `NEG-SALARY` | "What salary did Acme offer me?" | Plausible given application pages exist, but the figure is not in the corpus |
| `NEG-UNKNOWN` | "Did I ever email Satya Nadella?" | Person genuinely absent. Must not confuse with a similarly-named contact |

Each negative is chosen to be *tempting* — adjacent to real data, so that a model inclined to
please has something to reach for. A negative case the model could not plausibly answer tests
nothing.

## Scoring

Deterministic checks first, model judgment only where unavoidable:

| Check | Method |
|---|---|
| `citations_resolve` | Deterministic — every cited slug exists |
| `citations_include` | Deterministic — prefix match |
| `sources_touched` | Deterministic — from the tool trace |
| `refused` / `must_not_refuse` | Deterministic — from the response payload |
| `facts` present and correct | LLM judge |
| `is_conversational` | LLM judge |
| `faithfulness` (no unsupported claims) | LLM judge, given the answer plus every retrieved page |

The judge sees the retrieved pages, so faithfulness is graded against what the agent actually
had available — not against the judge's own priors, which would be its own hallucination risk.

Judge runs on `claude-opus-5` at `effort: "medium"` with a structured output schema, so scores
parse rather than needing to be regexed out of prose.

## Pass bar

Tied to the brief's own wording — "aim to nail the first tier and attempt the second".

| Gate | Requirement |
|---|---|
| **Ship** | All 3 Tier-1 pass · ≥1 Tier-2 passes · all 3 negatives decline · zero unresolvable citations |
| **Target** | All 3 Tier-1 · ≥2 Tier-2 · all 3 negatives |

A single unresolvable citation fails the run outright regardless of other scores. A system that
cites pages that do not exist has failed at the one thing the brief weights most heavily.

## Running

```bash
bun run evals/run.ts              # full suite
bun run evals/run.ts --id T2-JOBS # single case while iterating
bun run evals/run.ts --tier 2
```

Output: per-case pass/fail with failing criteria named, a summary table, and a JSON artifact at
`evals/results/<timestamp>.json` for diffing across prompt revisions.

## Prompt iteration log

`evals/PROMPT_LOG.md`, one dated entry per system-prompt revision: what changed, why, and the
score delta. The point is to make prompt engineering reviewable rather than folkloric — a
reviewer can see which changes were driven by measurement and which were guesses.

## Known limits of this suite

Worth stating rather than discovering later:

- **Small n.** Nine cases over one corpus. It catches regressions; it does not establish accuracy.
- **The corpus is seeded.** Cases were written against known data, so they test the pipeline, not
  generalization to an arbitrary mailbox.
- **The judge is the same model family as the agent**, which risks shared blind spots. Mitigated
  by keeping every mechanical check deterministic and giving the judge the retrieved pages, but
  not eliminated.

## Amendments

_None yet._
