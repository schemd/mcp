# @schemd/mcp

Zero-dependency Model Context Protocol (MCP) server for `schemd` — built directly on `@schemd/core`, `@schemd/json`, and `@schemd/layout`.

[MCP tools and examples](https://schemd.johnowolabiidogun.dev/packages/mcp) · [Machine interfaces](https://schemd.johnowolabiidogun.dev/docs/latest/machine-interfaces) · [Circuit playground](https://schemd.johnowolabiidogun.dev/playground)

Use `@schemd/core` 1.7.0 or later for `fence.standard` and `@schemd/json` 0.1.1 or later for that field in `schemd_from_json`. Install `@schemd/layout` 0.1.1 for standard-aware measurement. Existing documents without a sheet standard continue to work on core 1.6.x and the 0.1.0 companions.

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

Use Node.js 24 or newer and Bun 1.4.5. Run `bun ci`, `bun run check`, `bun run build`,
`bun run test:coverage` and `node scripts/check-package.mjs` to verify a checkout.

Push a tag matching the manifest (for example, `v0.1.1`) on a commit from `main`
with a corresponding changelog section. GitHub Actions tests the installed package
on Linux x64, Linux ARM64, Intel macOS and Windows x64 with Node.js 24 and 26.
All eight combinations must pass before `Verify` can succeed. After verification,
`ci.yml` publishes the tarball via npm trusted publishing and creates a GitHub release.

Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)
for GitHub Actions with organization `schemd`, repository `mcp` and workflow
filename `ci.yml`. Leave the environment blank and allow direct `npm publish`.
