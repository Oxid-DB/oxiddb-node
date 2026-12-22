/** Any JSON value, as returned in document `fields` and hydrated property maps. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

/**
 * A property name → value(s) map, as produced by the server's
 * `hydrate_individual`: a single value is bare, multiple values become an array.
 */
export type PropertyMap = Record<string, JsonValue>;
