#!/usr/bin/env bash
#
# Language-neutral contract seed for the Oxid-DB SDKs.
#
# Builds a small, deterministic beverage ontology + 4-dim vectors so the SDK
# contract fixtures stay readable and reproducible across CI runs — no model
# download, no network, no randomness.
#
# WHY IMPERATIVE (not `oxd load`): `oxd load` writes only the ontology +
# dictionary, never vectors (crates/oxd-cli/src/main.rs cmd_load), and there is
# no loadable beverages.csv/.owl in examples/ — the demo is imperative shell.
# Several fixtures (/individuals/{iri}/_similar, NEAR/hybrid /query, vector
# tie-ordering) need real vectors, so the seed authors them here. The vectors
# below are lifted verbatim from examples/demo.sh.
#
# NOTE on the CLI invocation: the binary is `oxd` (crate oxd-cli, [[bin]]
# name = "oxd"), and `--db` is a NON-GLOBAL top-level arg that MUST precede the
# subcommand: `oxd --db <dir> <subcommand>`.
#
# Usage:
#   OXD=target/release/oxd DB=/tmp/oxd_contract.db ./seed.sh
#   (defaults: OXD=<repo>/target/release/oxd, DB=/tmp/oxd_contract.db)
#
# Data-property enrichment (2026-07-18): the beverage ontology + vectors below
# back schema, ontology, collections, individual-detail, IS-A/NEAR query,
# similar, and classify. The `people` document collection added at the end
# (a bridge mapping + `oxd doc insert`) additionally backs the /properties
# (data + object properties), hydrate-whitelist, /documents, /collections/_map,
# and /documents/{name}/_schema|stats|indexes fixtures — those endpoints are
# empty/404 without a document collection. `oxd doc insert` auto-types each doc
# as a Person and materialises `name`/`score` data properties + a `manager`
# object property through the bridge, deterministically and offline.
#
# Geo enrichment (sdk-sync, 2026-09-13): an unmapped `places` document
# collection with three `$geo` GeoPoint docs (Amsterdam / Utrecht / Paris)
# backs the 0.9.7 geo fixtures (geo-search, WITHIN / SORT DISTANCE, `$geo`
# echo, spatial index). Still offline: `oxd doc insert` only.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
OXD="${OXD:-$REPO_ROOT/target/release/oxd}"
DB="${DB:-/tmp/oxd_contract.db}"

if [ ! -x "$OXD" ]; then
  echo "error: oxd binary not found/executable at '$OXD'" >&2
  echo "build it with: cargo build --release -p oxd-cli   (produces target/release/oxd)" >&2
  exit 1
fi

# Fresh DB each run so the seed is deterministic.
rm -f "$DB"
echo ">>> init (4-dimensional vectors) -> $DB"
"$OXD" --db "$DB" init --dim 4
# defcoll-03: a fresh DB ships empty, so create the 4-D `default` collection the
# no-collection `insert --vector` calls below target (and the SDK tests browse).
"$OXD" --db "$DB" collection create default --dim 4

echo ">>> class hierarchy"
"$OXD" --db "$DB" subclass AlcoholicBeverage Beverage
"$OXD" --db "$DB" subclass Beer AlcoholicBeverage
"$OXD" --db "$DB" subclass Wine AlcoholicBeverage
"$OXD" --db "$DB" subclass Spirits AlcoholicBeverage
# Beer styles
"$OXD" --db "$DB" subclass Lager Beer
"$OXD" --db "$DB" subclass Pilsner Beer
"$OXD" --db "$DB" subclass Stout Beer
"$OXD" --db "$DB" subclass IPA Beer
"$OXD" --db "$DB" subclass WheatBeer Beer
"$OXD" --db "$DB" subclass Porter Beer
# Wine styles
"$OXD" --db "$DB" subclass RedWine Wine
"$OXD" --db "$DB" subclass WhiteWine Wine
# Spirits styles
"$OXD" --db "$DB" subclass Whiskey Spirits
"$OXD" --db "$DB" subclass Vodka Spirits
"$OXD" --db "$DB" subclass Gin Spirits
"$OXD" --db "$DB" subclass Tequila Spirits

echo ">>> disjointness axioms"
"$OXD" --db "$DB" disjoint Beer Wine
"$OXD" --db "$DB" disjoint Beer Spirits
"$OXD" --db "$DB" disjoint Wine Spirits

echo ">>> individuals + 4-dim vectors (20)"
"$OXD" --db "$DB" insert --individual Heineken       --class Lager     --vector "0.4,0.2,0.1,0.4"
"$OXD" --db "$DB" insert --individual BudLight       --class Lager     --vector "0.2,0.15,0.05,0.25"
"$OXD" --db "$DB" insert --individual Corona         --class Lager     --vector "0.25,0.2,0.15,0.35"
"$OXD" --db "$DB" insert --individual PilsnerUrquell --class Pilsner   --vector "0.7,0.1,0.1,0.5"
"$OXD" --db "$DB" insert --individual Staropramen    --class Pilsner   --vector "0.6,0.15,0.1,0.45"
"$OXD" --db "$DB" insert --individual Guinness       --class Stout     --vector "0.9,0.3,0.0,0.7"
"$OXD" --db "$DB" insert --individual ImperialStout  --class Stout     --vector "0.95,0.35,0.05,0.9"
"$OXD" --db "$DB" insert --individual BrewDogPunkIPA --class IPA       --vector "0.8,0.1,0.2,0.6"
"$OXD" --db "$DB" insert --individual Lagunitas      --class IPA       --vector "0.85,0.05,0.15,0.7"
"$OXD" --db "$DB" insert --individual SierraNevada   --class IPA       --vector "0.75,0.1,0.2,0.6"
"$OXD" --db "$DB" insert --individual Hoegaarden     --class WheatBeer --vector "0.3,0.3,0.2,0.4"
"$OXD" --db "$DB" insert --individual FoundersPorter --class Porter    --vector "0.7,0.4,0.05,0.65"
"$OXD" --db "$DB" insert --individual Merlot         --class RedWine   --vector "0.3,0.5,0.5,0.8"
"$OXD" --db "$DB" insert --individual Chianti        --class RedWine   --vector "0.4,0.4,0.55,0.85"
"$OXD" --db "$DB" insert --individual Chardonnay     --class WhiteWine --vector "0.2,0.6,0.4,0.6"
"$OXD" --db "$DB" insert --individual Riesling       --class WhiteWine --vector "0.1,0.8,0.65,0.4"
"$OXD" --db "$DB" insert --individual JackDaniels    --class Whiskey   --vector "0.6,0.4,0.1,0.95"
"$OXD" --db "$DB" insert --individual Absolut        --class Vodka     --vector "0.1,0.05,0.05,0.85"
"$OXD" --db "$DB" insert --individual Hendricks      --class Gin       --vector "0.5,0.1,0.3,0.85"
"$OXD" --db "$DB" insert --individual PatronSilver   --class Tequila   --vector "0.3,0.15,0.4,0.9"

echo ">>> document collection 'people' (bridge mapping: name/score data + manager object)"
"$OXD" --db "$DB" collection map people \
  --class Person \
  --field name=name \
  --field score=score:data \
  --field manager=manager:object
# Carol first so Bob/Alice can reference her via the `manager` object property.
"$OXD" --db "$DB" doc insert people --iri Carol --data '{"name":"Carol","score":7}'
"$OXD" --db "$DB" doc insert people --iri Bob   --data '{"name":"Bob","score":5,"manager":"Carol"}'
"$OXD" --db "$DB" doc insert people --iri Alice --data '{"name":"Alice","score":9,"manager":"Carol"}'

# geo (sdk-sync, 2026-09-13): an UNMAPPED `places` document collection whose
# `location` field is a `GeoPoint` (`{"$geo":{"lat","lon"}}`, geo-01). It backs
# the /collections/places/geo-search, OxQL `WITHIN` / `SORT DISTANCE`,
# `$geo`-echo (GET /documents) and spatial-index fixtures. IRIs are the
# server's auto-generated `places#0..2` (insertion order), so the fixtures can
# address them deterministically. The spatial index on `location` is NOT
# created here: the CLI has no index command (`oxd collection --help`), so the
# `collection-create-spatial-index` contract scenario creates it over HTTP
# (POST /collections/places/indexes {"field":"location","spatial":true}) before
# the geo scenarios run; geo-search itself does not require the index.
echo ">>> document collection 'places' (unmapped; \$geo GeoPoint field 'location')"
"$OXD" --db "$DB" doc insert places --data '{"name":"Amsterdam","location":{"$geo":{"lat":52.37,"lon":4.90}}}'
"$OXD" --db "$DB" doc insert places --data '{"name":"Utrecht","location":{"$geo":{"lat":52.09,"lon":5.12}}}'
"$OXD" --db "$DB" doc insert places --data '{"name":"Paris","location":{"$geo":{"lat":48.86,"lon":2.35}}}'

echo ">>> classify"
"$OXD" --db "$DB" classify

echo ">>> seed complete: $DB"
