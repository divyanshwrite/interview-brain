# 00 — Overview

**Status:** authored 2026-08-09, before implementation. Revised only by dated amendment
(see §Amendments at the bottom of each spec file).

## Problem

Facts about my working life are scattered across tools that cannot see each other. Gmail knows
that I emailed a recruiter and that a file was attached. Drive knows that a file exists, its
checksum, and who it is shared with. Neither can answer *"did I actually send Priya the contract
draft, and did she reply?"* — because the answer requires a join across both.

Search does not fix this. Search returns pages; the question needs an answer.

## What this is

A conversational agent over my own Gmail and Google Drive, storing everything in
[gbrain](https://github.com/garrytan/gbrain) as an interlinked markdown knowledge base backed by
Postgres (pgvector + BM25 + a typed relationship graph). A chat UI takes a natural-language
question and returns a grounded, cited, prose answer.

The design bet: **correlation is computed deterministically at ingest time and stored as typed
graph edges; the language model traverses those edges rather than guessing at them.** A model
asked to infer "this Drive file is the attachment from that email" from two text snippets will
sometimes be right. A checksum comparison is always right. The model's job is judgment and
synthesis, not record linkage.

## Users

One user: the operator, running locally against their own (or a throwaway) Google account.
No multi-tenancy, no auth, no sharing.

## Goals

- **G1** — Answer single-source questions conversationally, not as a search dump.
- **G2** — Answer cross-source questions that require combining Gmail and Drive in one answer.
- **G3** — Never fabricate. Every factual claim traces to a stored page. Absence of evidence is
  reported as absence, not filled in.
- **G4** — Make the reasoning legible: the user can see which sources were consulted and open
  the underlying email or file.

## Non-goals

- Write access to Gmail or Drive. Everything is read-only.
- Real-time sync. Ingestion is a batch command the operator runs.
- Multi-user, authentication, or access control.
- Calendar, Slack, Notion. Two connectors is the requirement; see `01-requirements.md` §Deferred.
- Beating gbrain's own `think` synthesizer. We deliberately do not use it (see
  `03-agent-contract.md` §Why we do our own reasoning).

## Glossary

| Term | Meaning |
|---|---|
| **Page** | A markdown file with YAML frontmatter, the atomic unit of storage in gbrain |
| **Slug** | A page's stable identifier, e.g. `sources/gmail/18f3a2b` |
| **Edge** | A typed, directed relationship between two pages, e.g. `attached_file` |
| **Compiled truth** | The always-current summary at the top of a page, rewritten on each update |
| **Timeline** | The append-only evidence log at the bottom of a page, never rewritten |
| **Collector** | A deterministic script that pulls from an API and emits pages. Contains no LLM call |
| **Linker** | The pass that computes joins between pages and writes edges |
| **Join key** | The deterministic field comparison that establishes an edge (see `02-data-model.md`) |
| **Source page** | An immutable record of one external object (a Gmail thread, a Drive file) |
| **Derived page** | A page synthesized from source pages (a person, a job application) |

## Amendments

_None yet._
