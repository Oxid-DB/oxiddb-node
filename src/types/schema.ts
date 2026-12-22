import type { RequestOpts } from "../config.js";
import type { CollectionInfo } from "./collections.js";

/** Per-call options for `schema` — the `include_deprecated` query flag. */
export interface SchemaOpts extends RequestOpts {
  /** Keep deprecated classes in `classes`. Server default: `false`. */
  include_deprecated?: boolean;
}

/** `GET /schema` — classes, individual count, collections, classifier flags. */
export interface SchemaResponse {
  classes: string[];
  individuals: number;
  collections: CollectionInfo[];
  classified: boolean;
  consistent: boolean;
}
