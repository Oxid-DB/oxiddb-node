/**
 * W8 — fluent OxQL query builder. Client-side string assembly only; the wire
 * contract stays the text OxQL query the server already parses (no new server
 * capability). Byte-for-byte identical output across all SDKs is enforced by the
 * shared corpus drift test (`sdk/_contract/query-builder-corpus.json`); see
 * `sdk/_contract/QUERY-BUILDER.md` for the formatting contract.
 *
 * @example
 *   const oxql = queryBuilder().find("x").isA("Beer").near([0.9, 0.1, 0.5]).limit(5).toOxql();
 *   const res = await client.query({ query: oxql });
 */

import { OxidUsageError } from "./errors.js";

/** A value acceptable in a `where`/`near` clause. */
export type OxqlValue = string | number | boolean | OxqlValue[];

/** Distance unit accepted by `within()` (geo-02): kilometres, miles, metres. */
export type DistanceUnit = "km" | "mi" | "m";

/**
 * Escape a string for an OxQL double-quoted literal.
 *
 * apidx-11b. This was missing, in all seven SDKs, and it is not a cosmetic gap: a value
 * containing `"` terminated the literal early, so the query the builder emitted was a
 * DIFFERENT query. Verified over HTTP — `where("brewery", "=", 'Brouwerij "De Halve
 * Maan"')` produced
 *
 *     FIND ?x FROM beers WHERE ?x.brewery = "Brouwerij "De Halve Maan"" LIMIT 5
 *
 * which the server rejects with `400 BAD_REQUEST parse error … expected EOI`. A brewery
 * with a quote in its name was simply unqueryable through the builder, and a value chosen
 * by an attacker rather than a brewer is an injection: the tail of the value lands
 * OUTSIDE the literal, where the grammar reads it as more query.
 *
 * The escape set is exactly the five the OxQL grammar's `unescape_string_lit` accepts —
 * `\"`, `\\`, `\n`, `\t`, `\r` — and no others, because an unrecognised escape is a
 * parse error there rather than a silent pass-through. `\\` must be first: escaping the
 * backslash after the quote would re-escape the backslash this function just added.
 *
 * This mirrors the server's own `render_literal`, which had the same bug and was fixed in
 * the same series — so `parse(render(q))` and `parse(build(q))` now agree.
 */
function escapeOxqlString(v: string): string {
  return v
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")
    .replace(/\r/g, "\\r");
}

/** Format a value per the cross-SDK contract (see QUERY-BUILDER.md). */
function fmtValue(v: OxqlValue): string {
  if (typeof v === "string") return `"${escapeOxqlString(v)}"`;
  if (typeof v === "boolean") return v ? "true" : "false";
  // JS `String(number)` is shortest round-trip: 20 -> "20", 0.5 -> "0.5".
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return `[${v.map(fmtValue).join(", ")}]`;
  throw new TypeError(`unsupported OxQL value: ${String(v)}`);
}

/** The grammar's `reserved_kw`: whole-token, case-sensitive, never a bare name. */
const OXQL_RESERVED = new Set(["EXCEPT", "HAVING", "ORDER", "NOT", "TOP", "OR"]);

/**
 * Whether `name` is a valid bare OxQL `ident` — `[A-Za-z][A-Za-z0-9_:/#.]*` and not a
 * reserved keyword. Mirrors `is_bare_ident` in `crates/oxd-query/src/render.rs`.
 */
function isBareIdent(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_:/#.]*$/.test(name) && !OXQL_RESERVED.has(name);
}

/**
 * Spell a name in a position the grammar reads as `iri_ref | ident` (#1888): bare when
 * it is a valid bare ident — so every name that worked before is emitted byte-identically
 * — otherwise angle-bracketed, `<https://example.org/has-city>`. A hyphenated IRI has no
 * bare spelling, and the builder used to emit it bare, which the server refuses.
 *
 * A name the caller already bracketed (`<https://…>`) is emitted as given: that was the
 * only way to write one before the builder did it.
 *
 * Any other empty name, or one containing `>`, has no spelling at all (`iri_ref` is non-empty
 * and ends at the first `>`), so it is a usage error rather than a broken query.
 */
function nameToken(name: string): string {
  if (isBareIdent(name) || /^<[^>]+>$/.test(name)) return name;
  if (name === "" || name.includes(">")) {
    throw new OxidUsageError(
      `query builder: the name ${JSON.stringify(name)} is empty or contains ">" and cannot be written in OxQL`,
    );
  }
  return `<${name}>`;
}

/**
 * A WHERE predicate. A plain string is final text. The object form carries a name whose
 * spelling is decided in `toOxql()`, because it depends on whether the query has a
 * `FROM` and `from()` may be called after `where()`.
 */
type Predicate = string | { head: string; name: string; tail: string; bareUnderFrom: boolean };

/** Fluent OxQL builder. Chain the stages, then `toOxql()`. */
export class QueryBuilder {
  private variable = "x";
  private collection?: string;
  private predicates: Predicate[] = [];
  private aggregates: string[] = [];
  private groups: string[] = [];
  private projections: string[] = [];
  private sortClause?: string;
  private sortDistanceSet = false;
  private limitN?: number;
  private offsetN?: number;

  find(variable: string): this {
    this.variable = variable;
    return this;
  }

  from(collection: string): this {
    this.collection = collection;
    return this;
  }

  /**
   * `?<var> IS-A <class>`. A class that is not a bare OxQL name (a hyphenated IRI, a
   * reserved keyword) is emitted angle-bracketed; `toOxql()` throws `OxidUsageError` if
   * it is empty or contains `>`.
   */
  isA(className: string): this {
    this.predicates.push({
      head: `?${this.variable} IS-A `,
      name: className,
      tail: "",
      bareUnderFrom: false,
    });
    return this;
  }

  /**
   * `?<var>.<field> <op> <value>`. Without a `FROM` the field is a data-property IRI:
   * one that is not a bare OxQL name is emitted angle-bracketed (#1888), and `toOxql()`
   * throws `OxidUsageError` if it is empty or contains `>`. With a `FROM` it is a
   * document field path, which the server only accepts bare, so it is emitted as given.
   */
  where(field: string, op: string, value: OxqlValue): this {
    this.predicates.push({
      head: `?${this.variable}.`,
      name: field,
      tail: ` ${op} ${fmtValue(value)}`,
      bareUnderFrom: true,
    });
    return this;
  }

  near(vector: number[]): this {
    this.predicates.push(`NEAR ?${this.variable} TO ${fmtValue(vector)}`);
    return this;
  }

  project(...fields: string[]): this {
    this.projections.push(...fields);
    return this;
  }

  /**
   * Geo predicate (geo-02, server ≥ 0.9.7): keep hits whose `GeoPoint` `field`
   * lies within `distance` `unit` of `(lat, lon)`. Each matching hit carries
   * `distance_m`. Joins the other WHERE predicates with `AND`.
   */
  within(field: string, distance: number, unit: DistanceUnit, lat: number, lon: number): this {
    this.predicates.push(
      `?${this.variable}.${field} WITHIN ${fmtValue(distance)} ${unit} OF (${fmtValue(lat)}, ${fmtValue(lon)})`,
    );
    return this;
  }

  /**
   * `SORT <field> ASC|DESC`. Mutually exclusive with {@link sortDistance}
   * (throws `OxidUsageError` if both are set).
   */
  sort(field: string, dir: "ASC" | "DESC"): this {
    if (this.sortDistanceSet) {
      throw new OxidUsageError("sort() and sortDistance() are mutually exclusive — one SORT slot");
    }
    this.sortClause = `${field} ${dir}`;
    return this;
  }

  /**
   * `SORT DISTANCE(?v.<field>, (<lat>, <lon>))` — nearest-first by great-circle
   * distance (geo-02, server ≥ 0.9.7). Occupies the single SORT slot: mutually
   * exclusive with {@link sort} (throws `OxidUsageError` if both are set).
   */
  sortDistance(field: string, lat: number, lon: number): this {
    if (this.sortClause !== undefined && !this.sortDistanceSet) {
      throw new OxidUsageError("sort() and sortDistance() are mutually exclusive — one SORT slot");
    }
    this.sortClause = `DISTANCE(?${this.variable}.${field}, (${fmtValue(lat)}, ${fmtValue(lon)}))`;
    this.sortDistanceSet = true;
    return this;
  }

  aggregate(...aggs: string[]): this {
    this.aggregates.push(...aggs);
    return this;
  }

  groupBy(...fields: string[]): this {
    this.groups.push(...fields);
    return this;
  }

  limit(n: number): this {
    this.limitN = n;
    return this;
  }

  offset(n: number): this {
    this.offsetN = n;
    return this;
  }

  /**
   * Assemble the OxQL string in canonical clause order. Throws `OxidUsageError` when a
   * name that needs angle brackets is empty or contains `>`.
   */
  toOxql(): string {
    let q = `FIND ?${this.variable}`;
    if (this.collection) q += ` FROM ${this.collection}`;
    if (this.predicates.length) {
      const hasFrom = Boolean(this.collection);
      const rendered = this.predicates.map((p) => {
        if (typeof p === "string") return p;
        const name = p.bareUnderFrom && hasFrom ? p.name : nameToken(p.name);
        return `${p.head}${name}${p.tail}`;
      });
      q += ` WHERE ${rendered.join(" AND ")}`;
    }
    if (this.aggregates.length) {
      q += ` AGGREGATE ${this.aggregates.join(", ")}`;
      if (this.groups.length) q += ` GROUP BY ${this.groups.join(", ")}`;
    }
    if (this.projections.length) q += ` PROJECT ${this.projections.join(", ")}`;
    if (this.sortClause) q += ` SORT ${this.sortClause}`;
    if (this.limitN !== undefined) q += ` LIMIT ${this.limitN}`;
    if (this.offsetN !== undefined) q += ` OFFSET ${this.offsetN}`;
    return q;
  }
}

/** Convenience factory: `queryBuilder().find("x")…`. */
export function queryBuilder(): QueryBuilder {
  return new QueryBuilder();
}
