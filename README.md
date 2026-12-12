# @schemd/mcp

Zero-dependency Model Context Protocol (MCP) server for `schemd` — built directly on `@schemd/core`, `@schemd/json`, and `@schemd/layout`.

## Configure in an MCP client

```json
{
  "mcpServers": {
    "schemd": {
      "command": "npx",
      "args": ["@schemd/mcp"]
    }
  }
}
```

Or locally:

```sh
node ./dist/cli.js
```

## Capabilities

- **10 tools**: `schemd_schema`, `schemd_compile`, `schemd_diagnose`, `schemd_inspect`, `schemd_describe`, `schemd_snapshot`, `schemd_decompile`, `schemd_from_json`, `schemd_layout`, `schemd_patch`.
- **5 resources**: `schemd://reference/grammar.ebnf`, `schemd://reference/grammar.gbnf`, `schemd://reference/schema.json`, `schemd://reference/descriptor.json`, `ui://schemd/preview.html`.
- **3 prompts**: `design_circuit`, `repair_schematic`, `explain_svg`.
- **Runtime-agnostic core**: `createSchemdMcpServer()` has zero `node:*` imports and enforces safe default resource limits (`DEFAULT_MCP_LIMITS`).

## Development and releases

Use Node.js 24 or newer and Bun 1.4.5. Check out [json](https://github.com/schemd/json)
and [layout](https://github.com/schemd/layout) at v0.1.0 beside this repo in
`../json` and `../layout`. Run `bun ci && bun run build` in each first. This lets
CI test the initial packages together before npm lists them. The release job also
checks that both peers have been published before it publishes MCP.

In this repo run `bun ci`, `bun run check`, `bun run build`,
`bun run test:coverage` and `node scripts/check-package.mjs` to verify a checkout.

Push a tag matching the manifest (for example, `v0.1.0`) on a commit from `main`
with a corresponding changelog section. GitHub Actions tests the installed package
on Linux, macOS and Windows with Node.js 24 and 26. After verification, `ci.yml`
publishes the verified tarball via npm trusted publishing and creates a GitHub release.

If npm needs initial authorization before trusted publishing is available, the
`v0.1.0` publish step alone accepts an optional `NPM_BOOTSTRAP_TOKEN` Actions
secret. Remove it after the first release and authorize GitHub Actions for this
repository's `ci.yml` in npm's trusted publisher settings.
