import type { RequestOpts } from "./config.js";
import type { QueryRequest, QueryHit } from "./types/query.js";
import { OxidDecodeError } from "./errors.js";

/** Minimal surface `paginate` needs from the client (avoids an import cycle). */
interface Queryable {
  query(
    req: QueryRequest,
    opts?: RequestOpts,
  ): Promise<{
    results: QueryHit[];
    next_cursor: string | null;
    has_more?: boolean;
  }>;
}

/**
 * Follow the cursor until the result set is exhausted, yielding each hit.
 *
 * apidx-02 — the loop terminates on `has_more`, which the server documents as the
 * authoritative "is there another page" answer, rather than inferring from a full page
 * (wrong exactly when the last page happens to be full). `next_cursor` is the token, not
 * the question. `has_more` is optional in the type only so this still works against a
 * pre-apidx-02 server, where the cursor alone decides.
 *
 * A server that says `has_more: true` and hands back no cursor is throwing an
 * unterminated walk at the caller; that is reported rather than silently treated as the
 * end, because "the stream stopped early" is indistinguishable from "that was all the
 * data" at the call site, and the difference matters to anything counting.
 *
 * ⚠️ **Ordering.** An OxQL `SORT` **is** carried across pages (apidx-02 added deep
 * cursors over `SORT` and `NEAR`); a walk of a sorted query yields the same sequence a
 * single large page would. Without a `SORT`, the order is **unspecified** — it is
 * whatever the engine's natural order for that path happens to be (extent order for an
 * unsorted `FROM`, which is NOT IRI order), so write a `SORT` if the order matters
 * rather than relying on what you observe.
 *
 * ⚠️ **Stability.** A page whose `cursor_stability` is `best_effort` — which is what a
 * sorted or `NEAR` query gets, since those page by offset over a ranking the index can
 * change — may shift its boundary under concurrent writes, so a long walk can repeat or
 * miss a row. `stable` (keyset) pages are unaffected. The ordering guarantee above is
 * about the ORDER; this is about what a concurrent write can do to the boundaries.
 */
export async function* paginate(
  client: Queryable,
  initial: QueryRequest,
  opts?: RequestOpts,
): AsyncGenerator<QueryHit> {
  let cursor = initial.cursor;
  for (;;) {
    const page = await client.query({ ...initial, cursor }, opts);
    for (const hit of page.results) yield hit;

    // `has_more === undefined` → a server that predates the field; fall back to the
    // cursor, which is what this loop used to do exclusively.
    const more = page.has_more ?? page.next_cursor !== null;
    if (!more) return;
    if (!page.next_cursor) {
      // A decode error rather than a bespoke type: the body does not match the
      // contract `QueryResponse` states (`has_more` and `next_cursor` cannot disagree),
      // which is exactly this category. `rawBody` carries the page that said so.
      throw new OxidDecodeError(
        "the server reported has_more: true but returned no next_cursor, so the " +
          "result set cannot be walked further. Stopping silently here would be " +
          "indistinguishable from a complete result.",
        JSON.stringify(page),
      );
    }
    cursor = page.next_cursor;
  }
}
