# testdata/

`contract/` is a **generated copy** of the shared Oxid-DB wire contract: the
recorded server responses, the query-builder corpus, the replay scenarios, the
seed script and the OpenAPI bundle that this SDK's tests check against.

- **Do not edit it here.** It is regenerated on every sync from the engine; a
  change belongs upstream, and an edit here is overwritten.
- **It is never shipped** to users of the package; it exists only so this
  repository can run its full test suite (and its release workflow) on its own.
- The tests look for it at `../_contract` (a sibling of the repo checkout) or at
  `$OXD_CONTRACT_DIR`. CI arranges that with `.github/actions/contract`; locally:

  ```bash
  export OXD_CONTRACT_DIR="$PWD/testdata/contract"
  ln -sfn "$PWD/testdata/contract" ../_contract   # for suites that read the sibling path
  ```
