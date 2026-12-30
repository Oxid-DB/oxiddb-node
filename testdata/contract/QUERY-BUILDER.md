# W8 — Fluent query builder contract (all 7 SDKs) — corpus v2 (2026-09-13: + within / sortDistance)

A client-side fluent builder that assembles an **OxQL string** (the wire contract
stays the text query the server already parses — no new server capability). Every
SDK ships the SAME builder API and MUST emit byte-identical OxQL for every case in
[`query-builder-corpus.json`](./query-builder-corpus.json), enforced by a per-SDK
**drift test** (W8d) that applies each case's `chain` to the builder and asserts
`toOxql()` == `expected_oxql`.

## Builder API (idiomatic per language, same semantics)
Chainable, then `toOxql()` (or the language's idiomatic terminal, e.g. `build()`):
- `find(var)` — sets the FIND variable → `FIND ?<var>`
- `from(collection)` — `FROM <collection>`
- `isA(class)` — WHERE predicate `?<var> IS-A <class>` (class spelled per *Name spelling* below)
- `where(field, op, value)` — WHERE predicate `?<var>.<field> <op> <value>` (ops: `>`, `>=`, `<`, `<=`, `=`, `!=`, `IN`, `CONTAINS`; field spelled per *Name spelling* below)
- `near(vector)` — WHERE predicate `NEAR ?<var> TO [<vector>]`
- `project(...fields)` — `PROJECT f1, f2`
- `sort(field, dir)` — `SORT <field> ASC|DESC`
- `within(field, distance, unit, lat, lon)` — WHERE predicate `?<var>.<field> WITHIN <distance> <unit> OF (<lat>, <lon>)` (unit ∈ `km` | `mi` | `m`; geo-02, server ≥ 0.9.7)
- `sortDistance(field, lat, lon)` — `SORT DISTANCE(?<var>.<field>, (<lat>, <lon>))` nearest-first; occupies the SORT slot and is mutually exclusive with `sort()` (a builder MUST raise its usage error if both are called)
- `aggregate(...aggs)` — `AGGREGATE a1, a2` (agg strings verbatim, e.g. `COUNT(*)`, `AVG(abv)`)
- `groupBy(...fields)` — `GROUP BY g1, g2`
- `limit(n)`, `offset(n)`

## Name spelling (#1888 — bare when possible, else angle-bracketed)
The grammar reads the class after `IS-A`, and the property after `?<var>.` when the query
has no `FROM`, as `iri_ref | ident`. A builder MUST emit such a name:

- **bare** when it is a valid bare ident: it matches `[A-Za-z][A-Za-z0-9_:/#.]*` (ASCII
  only, the WHOLE string — beware a regex `$` that also accepts a trailing newline) and is
  not one of the reserved keywords `EXCEPT`, `HAVING`, `ORDER`, `NOT`, `TOP`, `OR`
  (whole token, case-sensitive: `ORDERS` and `not` are bare). Every name that worked
  before #1888 is therefore emitted byte-identically;
- otherwise **angle-bracketed**, verbatim, no escaping: `<https://example.org/has-city>`,
  `<ORDER>`. A hyphenated IRI has no bare spelling; all seven builders used to emit it
  bare, which the server refuses;
- **as given** when the caller already bracketed it: `<`, at least one character, `>`, and no
  other `>`. `isA("<http://ex.org/my-class>")` was the only way to name such a class before
  #1888, so it must keep emitting the same text.

| position | rule |
|---|---|
| `isA(class)` | bare-or-bracketed, with or without `from()` |
| `where(field, …)` (every op, `IN` included), **no** `from()` in the chain | bare-or-bracketed |
| `where(field, …)` **with** `from()` | emitted exactly as given — the name is a document field path there and the server refuses a bracketed one |
| `within` / `sortDistance` / `sort` / `project` / `groupBy` / `from` / `find` | emitted exactly as given (document-only or non-IRI positions; the grammar takes no `iri_ref` there) |

`from()` may be called after `where()`, so the spelling is decided when the string is
assembled (`toOxql()`), not when `where()` is called.

**Any other name that is empty or contains `>` has no spelling** (`iri_ref` is
non-empty and ends at the first `>`). `toOxql()` MUST raise the SDK's usage error for it —
the same error `sort()` + `sortDistance()` raises (Go: `ToOxql` panics with
`*OxidUsageError`, as it already does for that conflict). It is raised at `toOxql()` in
every SDK, never at `isA()` / `where()`, because for `where` it depends on `from()`.

The builders have no relation-stage (`?x <pred> <obj>`) or `LIKE` method, so those two
`iri_ref` positions have nothing to spell. A method added for either MUST use this rule.

The reference is `is_bare_ident` / `push_name_token` in `crates/oxd-query/src/render.rs`.
Corpus cases: `where_hyphenated_iri_is_bracketed`, `in_hyphenated_iri_is_bracketed`,
`isa_hyphenated_iri_is_bracketed{,_under_from}`, `reserved_keyword_names_are_bracketed`,
`bare_names_stay_bare_without_from`, `already_bracketed_names_are_emitted_as_given`, and the two `…_stays_bare` under-`FROM` cases. Those
last two carry `"engine_parses": false`: the text is pinned because it must not change,
and `crates/oxd-query/tests/oxql_params_and_escapes.rs` asserts the engine refuses it (and
parses every other case).

## Clause order (fixed)
`FIND ?<var>` · `FROM <c>` · `WHERE <p1> AND <p2> …` · `AGGREGATE …` · `GROUP BY …` · `PROJECT …` · `SORT <f> <DIR>` · `LIMIT <n>` · `OFFSET <n>`.
WHERE predicates (isA / where / near / within, in call order) are joined by ` AND `. `SORT DISTANCE(...)` takes the SORT slot (after PROJECT, before LIMIT — the grammar rejects SORT before PROJECT).

## Value formatting (the cross-language hazard — follow EXACTLY)
- **string** → double-quoted, with the value ESCAPED: `"IPA"`, and
  `Brouwerij "De Halve Maan"` → `"Brouwerij \"De Halve Maan\""`.
  Escape exactly five characters, in this order — **backslash first**, or the backslash
  pass re-escapes the one the quote pass just added:

  | char | emit |
  |---|---|
  | `\` | `\\` |
  | `"` | `\"` |
  | newline | `\n` |
  | tab | `\t` |
  | carriage return | `\r` |

  Those five and **no others**: the grammar's `unescape_string_lit` treats an unrecognised
  escape as a parse ERROR, not a pass-through, so escaping (say) `\b` produces a query the
  server refuses — confirmed at the wire, `400 … unknown escape sequence \b in a string
  literal`.

  ⚠️ Only **two** of the five are correctness-critical, and it is worth knowing which:
  `string_lit` is `"\"" ~ ( "\\" ~ ANY | !("\"" | "\\") ~ ANY )* ~ "\""`, and `ANY` matches raw
  control characters — so a raw newline inside a literal PARSES and round-trips (verified:
  it fails only on the field name, exactly as the escaped form does). A raw `"` ends the
  literal, and a raw `\` starts an escape sequence that is probably invalid; those two, and
  only those two, can change what the query MEANS. Escaping newline/tab/CR is for a
  single-line, log-safe query and for fleet consistency. Emit all five anyway — a builder
  that escapes a subset is a builder whose output depends on the data — but do not describe
  the other three as a security fix.

  This rule governs the **public `quote()` / `Quote()` helpers too**, not only the builders.
  Four SDKs expose one (Go, Java, .NET, PHP) for hand-composed OxQL, and all four escaped
  just `"` and `\` — so the same value took different bytes depending on which entry point
  a caller used, within one SDK. Not a safety hole (both forms parse and compare equal), but
  it is exactly the kind of same-operation-two-encodings drift this file exists to prevent,
  and it is why the rule is stated here as a property of the OPERATION rather than of
  `fmtValue`. All four now share the builder's escaper. ⚠️ apidx-11b — this rule was MISSING and all seven builders interpolated
  raw, so a value containing `"` closed the literal early and the emitted query was a
  different query: verified over HTTP as `400 BAD_REQUEST parse error … expected EOI`. A
  value chosen by an attacker rather than by a brewer is an injection. The corpus cases
  `where_string_with_embedded_quote` and `where_string_with_all_five_escapes` pin it; Node
  additionally round-trips them through a live parser, because seven SDKs agreeing on an
  escape the server rejects is still seven SDKs being wrong.
- **boolean** → lowercase `true` / `false` (NOT `True`/`False`).
- **integer** (whole number) → no decimal point: `20`, `100`.
- **float** (non-integer) → shortest round-trip decimal, `.` separator, **invariant/POSIX locale** (never a locale comma): `0.5`, `0.9`.
- **array / list** (IN lists and `near` vectors) → `[v1, v2, …]` — each element formatted by the rules above, joined by `, `.
- Corpus values are chosen to format identically under every language's shortest-round-trip float formatter (e.g. `0.1`, `0.5`, `0.9`); still, use invariant-culture formatting so a locale never injects a `,`.

## Drift test (W8d)
Each SDK reads `../_contract/query-builder-corpus.json`, and for each case applies
`chain` (a list of `[method, ...args]`) to a fresh builder via a small dispatch,
then asserts the emitted string equals `expected_oxql`. A mismatch fails the SDK's
test suite. Regenerating the corpus (on an OxQL AST change) re-verifies all 7.
