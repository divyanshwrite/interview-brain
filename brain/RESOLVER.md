# RESOLVER

Decision tree for filing a page. Walk it in order; the first match wins.

1. **Is it a verbatim record of one external object?**
   - A Gmail thread -> `sources/gmail/<thread_id>`
   - A Drive file -> `sources/drive/<file_id>`
   - Source pages are written by collectors and are never hand-edited. They are
     overwritten wholesale on change.

2. **Is it a human?** -> `people/<slug>`
   One page per human, not per address. Multiple addresses for the same person
   fold into one page's `emails` list.

3. **Is it an organisation?** -> `companies/<slug>`

4. **Is it a job application?** -> `applications/<company>-<role>`
   The cross-source join entity: links the threads that evidence it and the
   Drive file that was submitted.

5. **Nothing fits** -> `inbox/`
   A non-empty inbox is a signal that the schema needs to evolve, not a
   dumping ground.

## Rules

- **One primary home per entity.** MECE applies to directories, not to reality:
  a person who is also a hiring manager gets one page in `people/`, with typed
  edges expressing the rest.
- **Compiled truth above the rule, timeline below it.** Above is rewritten to
  stay current; below is append-only evidence.
- **Every derived claim cites its source page.** A status with no evidence slug
  is a bug.
- **Edges are computed, never guessed.** See spec/02-data-model.md.
