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

/** Fluent OxQL builder. Chain the stages, then `toOxql()`. */
export class QueryBuilder {
  private variable = "x";
  private collection?: string;
  private predicates: string[] = [];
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

  isA(className: string): this {
    this.predicates.push(`?${this.variable} IS-A ${className}`);
    return this;
  }

  where(field: string, op: string, value: OxqlValue): this {
    this.predicates.push(`?${this.variable}.${field} ${op} ${fmtValue(value)}`);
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

  /** Assemble the OxQL string in canonical clause order. */
  toOxql(): string {
    let q = `FIND ?${this.variable}`;
    if (this.collection) q += ` FROM ${this.collection}`;
    if (this.predicates.length) q += ` WHERE ${this.predicates.join(" AND ")}`;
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
