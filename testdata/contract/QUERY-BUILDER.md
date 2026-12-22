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
- `isA(class)` — WHERE predicate `?<var> IS-A <class>`
- `where(field, op, value)` — WHERE predicate `?<var>.<field> <op> <value>` (ops: `>`, `>=`, `<`, `<=`, `=`, `!=`, `IN`, `CONTAINS`)
- `near(vector)` — WHERE predicate `NEAR ?<var> TO [<vector>]`
- `project(...fields)` — `PROJECT f1, f2`
- `sort(field, dir)` — `SORT <field> ASC|DESC`
- `within(field, distance, unit, lat, lon)` — WHERE predicate `?<var>.<field> WITHIN <distance> <unit> OF (<lat>, <lon>)` (unit ∈ `km` | `mi` | `m`; geo-02, server ≥ 0.9.7)
- `sortDistance(field, lat, lon)` — `SORT DISTANCE(?<var>.<field>, (<lat>, <lon>))` nearest-first; occupies the SORT slot and is mutually exclusive with `sort()` (a builder MUST raise its usage error if both are called)
- `aggregate(...aggs)` — `AGGREGATE a1, a2` (agg strings verbatim, e.g. `COUNT(*)`, `AVG(abv)`)
- `groupBy(...fields)` — `GROUP BY g1, g2`
- `limit(n)`, `offset(n)`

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
