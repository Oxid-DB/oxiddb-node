import type { JsonValue } from "./common.js";

export interface LogicalStage {
  description: string;
  estimated_cardinality: number;
}

export interface VectorStage {
  description: string;
  collection_size: number;
}

/** `POST /explain` — the plan without executing the query. */
export interface ExplainResponse {
  strategy: string;
  total_individuals: number;
  combined_selectivity: number;
  estimated_results: number;
  logical_stages: LogicalStage[];
  vector_stages: VectorStage[];
  /** Human-readable rendering of the plan. */
  display: string;
}

export interface AnalyzedLogicalStage extends LogicalStage {
  /**
   * #1113: `null` when the chosen strategy never evaluated this stage, so
   * there is no measurement to report. `0` means the stage DID run and
   * matched nothing — the two are different answers and must stay apart.
   */
  actual_cardinality: number | null;
  /** #1113: `null` when the stage was never evaluated. */
  elapsed_micros: number | null;
}

export interface AnalyzedVectorStage extends VectorStage {
  /** #1113: `null` when the strategy never evaluated this vector stage. */
  actual_results: number | null;
  /** #1113: `null` when the stage was never evaluated. */
  elapsed_micros: number | null;
}

export interface AnalyzedDocumentStage {
  description: string;
  estimated_cardinality: number;
  /** #1113: `null` when the stage was never evaluated. */
  actual_cardinality: number | null;
  /** #1113: `null` when the stage was never evaluated. */
  elapsed_micros: number | null;
}

export interface AnalyzedAggregationStage {
  description: string;
  docs_scanned: number;
  groups_produced: number;
  elapsed_micros: number;
}

export interface ExplainAnalyzePlan {
  strategy: string;
  total_individuals: number;
  combined_selectivity: number;
  logical_stages: AnalyzedLogicalStage[];
  vector_stages: AnalyzedVectorStage[];
  /** Empty array on FROM-less (non-document) queries. */
  document_stages: AnalyzedDocumentStage[];
  document_collection?: string | null;
  display: string;
  /** Present only when the vector stage ran behind a filter. */
  vector_candidates_before_filter?: number;
  vector_candidates_after_filter?: number;
  measured_selectivity?: number;
  /** Present only for AGGREGATE queries. */
  aggregation_stage?: AnalyzedAggregationStage;
}

export interface ExplainAnalyzeHit {
  iri: string;
  score?: number;
  fields?: Record<string, JsonValue>;
}

/** `POST /explain/analyze` — plan + actual results + per-stage timing. */
export interface ExplainAnalyzeResponse {
  results: ExplainAnalyzeHit[];
  result_count: number;
  has_scores: boolean;
  plan: ExplainAnalyzePlan;
  aggregation?: JsonValue;
}
