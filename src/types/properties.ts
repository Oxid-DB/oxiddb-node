/**
 * The dominant `Literal` variant for a data property, `"Mixed"` when values disagree,
 * or `"Unknown"` when the property is declared but has no values yet (#1757).
 */
export type PropertyKind = "String" | "Integer" | "Float" | "Boolean" | "Mixed" | "Unknown";

export interface DataPropertyInfo {
  name: string;
  kind: PropertyKind;
  /** Distinct subjects with at least one value for this property; `0` for a declared, unused one. */
  individuals: number;
}

export interface ObjectPropertyInfo {
  name: string;
  individuals: number;
}

/** `GET /properties` — interned data/object property names + usage counts. */
export interface PropertiesResponse {
  data_properties: DataPropertyInfo[];
  object_properties: ObjectPropertyInfo[];
}
