# Changelog

## [0.1.2] - 2026-12-25

Validate `schemd_patch` edits by operation before any of them is applied. Unknown operations, missing or unknown properties, values of the wrong type, line breaks in text and colors that are not exactly one color now return an error with `issues` that point at each edit. Before, an unknown operation reported success, and a coordinate that was not a number wrote `NaN` into the source. Each item in the `options` of `add-connection` must be a single option.

Describe all seven operations in the `inputSchema` of `schemd_patch`.

Report inherited names such as `toString` as unknown component kinds in `schemd_schema` instead of returning an internal JavaScript error.

Test against the newest core 1.x in CI as well as the locked 1.6.1.

## [0.1.1] - 2026-12-13

Validate sheet standards on tool calls and JSON-RPC requests. Advertise IEC and IEEE only when the installed peers support them. Older installations receive an upgrade diagnostic for unsupported requests.

## [0.1.0]

Expose Schemd compilation, diagnostics, layout and JSON conversion through an MCP server with a stdio CLI, 10 tools, five resources and three prompts.
