![Oxid-DB node SDK](assets/oxid-db-sdk-nodejs.jpeg)

# Oxid-DB Node.js client

[![npm](https://img.shields.io/npm/v/@oxiddb/node.svg)](https://www.npmjs.com/package/@oxiddb/node)
[![Node.js](https://img.shields.io/node/v/@oxiddb/node.svg)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A typed Node.js client for [Oxid-DB](https://www.oxid-db.com), the neurosymbolic
ontology + vector database. It talks to a running `oxd-server` over HTTP; every
public endpoint is a typed method.

The client supports Node.js 20 and higher. For browser apps, use
[`@oxiddb/web`](https://github.com/Oxid-DB/oxiddb-web).

## Installation

```bash
npm install @oxiddb/node
```

## Quick start

```ts
import { OxidClient } from "@oxiddb/node";

const db = new OxidClient({ baseUrl: "http://127.0.0.1:7878" });

// Insert an individual.
await db.insert({ iri: "Heineken", class: "Lager" });

// Run an OxQL query, binding values with `params`.
const page = await db.query({
  query: "FIND ?x WHERE ?x IS-A Beer LIMIT $n",
  params: { n: 20 },
});
console.log(page.results.map((r) => r.iri));

// Or stream every hit across pages.
for await (const hit of db.queryAll({ query: "FIND ?x WHERE ?x IS-A Beverage" })) {
  console.log(hit.iri);
}
```

More in [`examples/`](examples/).

## Client versions

Until `oxd-server` reaches 1.0, the client version tracks the server minor it
is tested against. Use the client version that matches your server.

## Documentation

- [Oxid-DB website](https://www.oxid-db.com)
- The TypeScript types in [`src/`](src/) document every method, option and
  response field.

## Support

- Report bugs and request features in
  [GitHub issues](https://github.com/Oxid-DB/oxiddb-node/issues).

## Development

```bash
npm install
npm run lint
npm run typecheck
npm test          # unit + contract + integration (needs a built `oxd` server)
```

## License

This client is licensed under the **MIT License**; see [`LICENSE`](LICENSE) and
[`NOTICE`](NOTICE).

> [!IMPORTANT]
> The MIT licence covers this client only. The Oxid-DB server it talks to is
> licensed under the **PolyForm Noncommercial License 1.0.0**
> ([terms](https://polyformproject.org/licenses/noncommercial/1.0.0)):
> commercial use of the server, including running it in production or offering
> it as a service, requires a separate licence. See <https://www.oxid-db.com>.
