/**
 * `@schemd/mcp` — zero-dependency Model Context Protocol server for `schemd`.
 *
 * Runtime-agnostic JSON-RPC 2.0 core (`createSchemdMcpServer`) plus a thin
 * line-delimited stdio adapter (`attachStdioTransport`). Exposes 10 tools,
 * 5 resources (EBNF, GBNF, JSON Schema, full descriptor, and interactive HTML
 * preview viewer), and 3 workflow prompts.
 *
 * @packageDocumentation
 */
import {
	compileSchematic,
	COMPONENT_KINDS,
	parseSchematic,
	parseSchematicColor,
	schematicSourceMap,
	type SchemdOutputMode,
	type SchematicFence,
	type SchematicLimitOptions
} from '@schemd/core';
import { parseSchematicSvg } from '@schemd/core/decompile';
import { describeSchematic } from '@schemd/core/describe';
import { auditSchematic, classifyDiagnostic, diagnoseSchematicStructured } from '@schemd/core/diagnostics';
import { patchSchematicSource, type SchematicSourceEdit } from '@schemd/core/format';
import {
	buildSchemdEbnf,
	buildSchemdGbnf,
	buildSchemdJsonSchema,
	SCHEMATIC_LANGUAGE_DESCRIPTOR
} from '@schemd/core/grammar';
import { describeComponentPorts, SCHEMATIC_COMPONENT_SCHEMAS } from '@schemd/core/schema';
import { snapshotSchematic } from '@schemd/core/snapshot';
import { compileSchemdJson, jsonToSchemd, validateSchemdJson } from '@schemd/json';
import { layoutSchematic } from '@schemd/layout';

/** MCP server metadata. */
export const SERVER_INFO = Object.freeze({
	name: '@schemd/mcp',
	version: '0.1.1'
});

/** Supported MCP protocol revisions (newest preferred). */
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(['2025-03-26', '2024-11-05'] as const);

/** Default safety budgets applied to untrusted agent tool calls. */
export const DEFAULT_MCP_LIMITS: SchematicLimitOptions = Object.freeze({
	components: 512,
	connections: 2048,
	sourceCharacters: 262_144,
	wireCrossings: 2048,
	svgOutputBytes: 2_097_152,
	placementDepth: 64,
	routingAttempts: 16
});

/** JSON-RPC 2.0 request envelope. */
export interface JsonRpcRequest {
	readonly jsonrpc: '2.0';
	readonly id?: string | number | null;
	readonly method: string;
	readonly params?: Readonly<Record<string, unknown>>;
}

/** JSON-RPC 2.0 response envelope. */
export interface JsonRpcResponse {
	readonly jsonrpc: '2.0';
	readonly id: string | number | null;
	readonly result?: unknown;
	readonly error?: { readonly code: number; readonly message: string };
}

/** Minimal tool call result returned by MCP `tools/call`. */
export interface McpToolResult {
	readonly content: readonly { readonly type: 'text'; readonly text: string }[];
	readonly structuredContent: Readonly<Record<string, unknown>>;
	readonly isError?: boolean;
}

/** Tool descriptor served by `tools/list`. */
export interface McpToolDefinition {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: Readonly<Record<string, unknown>>;
}

/** Resource descriptor served by `resources/list`. */
export interface McpResourceDefinition {
	readonly uri: string;
	readonly name: string;
	readonly description: string;
	readonly mimeType: string;
}

/** Prompt descriptor served by `prompts/list`. */
export interface McpPromptDefinition {
	readonly name: string;
	readonly description: string;
	readonly arguments: readonly { readonly name: string; readonly description: string; readonly required?: boolean }[];
}

/** Options for {@link createSchemdMcpServer}. */
export interface SchemdMcpServerOptions {
	/** Resource ceiling merged over {@link DEFAULT_MCP_LIMITS}. */
	readonly limits?: SchematicLimitOptions;
}

/** Runtime-agnostic MCP server handle. */
export interface SchemdMcpServer {
	readonly tools: readonly McpToolDefinition[];
	readonly resources: readonly McpResourceDefinition[];
	readonly prompts: readonly McpPromptDefinition[];
	callTool(name: string, args?: Readonly<Record<string, unknown>>): McpToolResult;
	handleMessage(raw: unknown): JsonRpcResponse | undefined;
	handleLine(line: string): string | undefined;
}

/** Self-contained zero-dependency HTML preview viewer (`ui://schemd/preview.html`). */
export const PREVIEW_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>schemd preview</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { margin: 0; display: grid; grid-template-rows: auto 1fr; height: 100vh; background: Canvas; color: CanvasText; }
  header { display: flex; gap: 8px; align-items: center; padding: 8px 12px; border-bottom: 1px solid color-mix(in srgb, CanvasText 15%, transparent); font-size: 13px; }
  button { font: inherit; padding: 4px 8px; cursor: pointer; }
  #stage { overflow: auto; display: grid; place-items: center; padding: 16px; }
  #canvas { transform-origin: center top; transition: transform 80ms linear; }
  #info { margin-left: auto; opacity: 0.75; }
</style>
</head>
<body>
<header>
  <strong>schemd</strong>
  <button id="zi" type="button">+</button>
  <button id="zo" type="button">-</button>
  <button id="zr" type="button">100%</button>
  <span id="info">Ready</span>
</header>
<main id="stage"><div id="canvas"></div></main>
<script>
  let scale = 1;
  const canvas = document.getElementById('canvas');
  const info = document.getElementById('info');
  const apply = () => { canvas.style.transform = 'scale(' + scale.toFixed(2) + ')'; };
  document.getElementById('zi').onclick = () => { scale = Math.min(4, scale * 1.25); apply(); };
  document.getElementById('zo').onclick = () => { scale = Math.max(0.25, scale / 1.25); apply(); };
  document.getElementById('zr').onclick = () => { scale = 1; apply(); };
  canvas.addEventListener('pointerover', (e) => {
    const node = e.target.closest('[data-node-id],[data-wire-from]');
    if (!node) return;
    info.textContent = node.dataset.nodeId
      ? node.dataset.nodeId + ' (' + (node.dataset.nodeKind || '') + ') line ' + (node.dataset.sourceLine || '?')
      : node.dataset.wireFrom + ' -> ' + node.dataset.wireTo + ' net ' + (node.dataset.wireNet || '');
  });
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (d && typeof d.svg === 'string') { canvas.innerHTML = d.svg; info.textContent = d.title || 'Loaded'; }
  });
</script>
</body>
</html>
`;

const CORE_STANDARD = 'standard' in SCHEMATIC_LANGUAGE_DESCRIPTOR.fence.attributes;
// JSON 0.1.0 delegates schema generation to core, but rejects standard itself.
// Probe the validator once so mixed installations advertise only usable fields.
const JSON_STANDARD = CORE_STANDARD && validateSchemdJson({
	fence: { standard: 'iec' },
	components: [{ kind: 'resistor', id: 'R1', at: { x: 100, y: 100 } }]
}).length === 0;

function documentSchema(): Readonly<Record<string, unknown>> {
	const schema = buildSchemdJsonSchema();
	if (CORE_STANDARD && !JSON_STANDARD) {
		const { properties } = schema as { properties: { fence: { properties: Record<string, unknown> } } };
		const { standard: _standard, ...fields } = properties.fence.properties;
		return { ...schema, properties: { ...properties, fence: { ...properties.fence, properties: fields } } };
	}
	return schema;
}

const FENCE_PROP = {
	type: 'object',
	properties: {
		title: { type: 'string' },
		bounds: {
			oneOf: [
				{ const: 'auto' },
				{ type: 'object', required: ['width', 'height'], properties: { width: { type: 'integer' }, height: { type: 'integer' } } }
			]
		},
		labels: { enum: ['both', 'value', 'id', 'none'] },
		...(CORE_STANDARD ? { standard: { enum: ['ieee', 'iec'] } } : {})
	}
};

/** The JSON Schema subset that describes a `schemd_patch` edit and that {@link validateField} enforces. */
interface FieldSchema {
	readonly type: string | readonly string[];
	readonly const?: string;
	readonly pattern?: string;
	readonly description?: string;
	readonly items?: FieldSchema;
	readonly properties?: Readonly<Record<string, FieldSchema>>;
	readonly required?: readonly string[];
	readonly propertyNames?: { readonly pattern: string };
	readonly additionalProperties?: false | FieldSchema;
}

const ID: FieldSchema = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]*$', description: 'Identifier: a letter, then letters, digits, _ or -.' };
const ENDPOINT: FieldSchema = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]*\\.[A-Za-z][A-Za-z0-9_+-]*$', description: 'Terminal written as ID.port.' };
const TEXT = { type: 'string', pattern: '^[^"\\n\\r\\u2028\\u2029]*$', description: 'Single-line text without double quotes.' } as const;
const COLOR: FieldSchema = { type: 'string', description: 'One color: #name, a hex color, rgb(...) or hsl(...).' };
const NUMBER: FieldSchema = { type: 'number' };
const OPTION_KEY = '^[a-z][a-z0-9-]*$';
const OPTION_VALUE: FieldSchema = { ...TEXT, type: ['string', 'number'] };

const editSchema = (op: SchematicSourceEdit['op'], properties: Readonly<Record<string, FieldSchema>>, required: readonly string[]): FieldSchema => ({
	type: 'object',
	required: ['op', ...required],
	properties: { op: { type: 'string', const: op }, ...properties },
	additionalProperties: false
});

/** Every `schemd_patch` operation. The advertised input schema and the validation both come from here. */
const EDIT_SCHEMAS: Readonly<Record<SchematicSourceEdit['op'], FieldSchema>> = {
	'add-component': editSchema('add-component', {
		kind: ID,
		id: ID,
		label: TEXT,
		at: { type: 'object', required: ['x', 'y'], properties: { x: NUMBER, y: NUMBER }, additionalProperties: false },
		color: COLOR,
		options: { type: 'object', propertyNames: { pattern: OPTION_KEY }, additionalProperties: OPTION_VALUE }
	}, ['kind', 'id', 'color']),
	'remove-component': editSchema('remove-component', {
		id: ID,
		removeConnections: { type: 'boolean', description: 'Also remove the connections of the component. Default: true.' }
	}, ['id']),
	'move-component': editSchema('move-component', { id: ID, x: NUMBER, y: NUMBER }, ['id', 'x', 'y']),
	'set-label': editSchema('set-label', { id: ID, label: { ...TEXT, description: `${TEXT.description} Omit it to remove the label.` } }, ['id']),
	'set-option': editSchema('set-option', {
		id: ID,
		key: { type: 'string', pattern: OPTION_KEY, description: 'Option name: a lowercase letter, then lowercase letters, digits or -.' },
		value: { ...OPTION_VALUE, description: `${TEXT.description} Omit it to remove the option.` }
	}, ['id', 'key']),
	'add-connection': editSchema('add-connection', {
		from: ENDPOINT,
		to: ENDPOINT,
		color: COLOR,
		options: {
			type: 'array',
			items: {
				type: 'string',
				pattern: '^[a-z][a-z-]*(?:=(?:"[^"\\n\\r\\u2028\\u2029]*"|[^\\s"\\[\\]]+))?$',
				description: 'One connection option per item, such as ortho, net=VCC or label="supply rail".'
			}
		}
	}, ['from', 'to', 'color']),
	'remove-connection': editSchema('remove-connection', { from: ENDPOINT, to: ENDPOINT }, ['from', 'to'])
};

const TOOLS: readonly McpToolDefinition[] = Object.freeze([
	{
		name: 'schemd_schema',
		description: 'Query @schemd/core component kinds, options, live valid ports (describeComponentPorts), or language descriptor sections.',
		inputSchema: {
			type: 'object',
			properties: {
				kind: { type: 'string', description: 'Optional component kind to inspect in detail.' },
				options: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional component options passed to describeComponentPorts.' },
				family: { enum: ['electrical', 'digital', 'quantum', 'uml'], description: 'Filter component kinds by family.' },
				section: { enum: ['fence', 'placement', 'connection', 'math', 'limits', 'colors', 'subcircuit', 'ebnf', 'gbnf', 'json-schema'] }
			}
		}
	},
	{
		name: 'schemd_compile',
		description: 'Compile schemd DSL to deterministic SVG with optional auto-layout, source map, and semantic hooks.',
		inputSchema: {
			type: 'object',
			required: ['source'],
			properties: {
				source: { type: 'string' },
				fence: FENCE_PROP,
				mode: { enum: ['default', 'embedded-css', 'full'] },
				idPrefix: { type: 'string' },
				includeSourceMap: { type: 'boolean' },
				autoLayout: { type: 'boolean' }
			}
		}
	},
	{
		name: 'schemd_diagnose',
		description: 'Validate schemd DSL and return structured diagnostics with sub-codes, line/column spans, validPorts hints, and label overlaps.',
		inputSchema: {
			type: 'object',
			required: ['source'],
			properties: { source: { type: 'string' }, fence: FENCE_PROP }
		}
	},
	{
		name: 'schemd_inspect',
		description: 'Audit a schemd document: netlist (nodes/nets/edges), 7 structural DRC rules, pure-geometry label overlaps, routing report, and placements.',
		inputSchema: {
			type: 'object',
			required: ['source'],
			properties: { source: { type: 'string' }, fence: FENCE_PROP }
		}
	},
	{
		name: 'schemd_describe',
		description: 'Generate a deterministic, drift-free English description of a schemd diagram derived from its netlist.',
		inputSchema: {
			type: 'object',
			required: ['source'],
			properties: { source: { type: 'string' }, fence: FENCE_PROP }
		}
	},
	{
		name: 'schemd_snapshot',
		description: 'Produce a canonical text geometry digest of component rectangles and trace vertices.',
		inputSchema: {
			type: 'object',
			required: ['source'],
			properties: { source: { type: 'string' }, fence: FENCE_PROP }
		}
	},
	{
		name: 'schemd_decompile',
		description: 'Recover canonical schemd DSL and an explicit lost-metadata list from a full-mode SVG.',
		inputSchema: {
			type: 'object',
			required: ['svg'],
			properties: { svg: { type: 'string' } }
		}
	},
	{
		name: 'schemd_from_json',
		description: 'Validate and convert strict JSON IR (@schemd/json) into canonical schemd DSL, optionally compiling and auditing to SVG.',
		inputSchema: {
			type: 'object',
			required: ['document'],
			properties: {
				document: { type: 'object' },
				compile: { type: 'boolean' },
				mode: { enum: ['default', 'embedded-css', 'full'] },
				defaultColor: { type: 'string' }
			}
		}
	},
	{
		name: 'schemd_layout',
		description: 'Run deterministic label-aware auto-layout (@schemd/layout) on coordinate-free or existing schemd DSL.',
		inputSchema: {
			type: 'object',
			required: ['source'],
			properties: {
				source: { type: 'string' },
				fence: FENCE_PROP,
				columnGap: { type: 'number' },
				rowGap: { type: 'number' },
				autoOrient: { type: 'boolean' },
				resolveLabels: { type: 'boolean' }
			}
		}
	},
	{
		name: 'schemd_patch',
		description: 'Apply surgical edits (add/remove/move component, set-label, set-option, add/remove connection) to schemd DSL and re-audit.',
		inputSchema: {
			type: 'object',
			required: ['source', 'edits'],
			properties: {
				source: { type: 'string' },
				edits: { type: 'array', items: { oneOf: Object.values(EDIT_SCHEMAS) } },
				fence: FENCE_PROP
			}
		}
	}
]);

const RESOURCES: readonly McpResourceDefinition[] = Object.freeze([
	{ uri: 'schemd://reference/grammar.ebnf', name: 'schemd EBNF grammar', description: 'Complete EBNF grammar for the schemd DSL.', mimeType: 'text/plain' },
	{ uri: 'schemd://reference/grammar.gbnf', name: 'schemd GBNF grammar', description: 'Constrained-decoding GBNF grammar (llama.cpp compatible).', mimeType: 'text/plain' },
	{ uri: 'schemd://reference/schema.json', name: 'schemd JSON IR Schema', description: 'Draft 2020-12 JSON Schema for @schemd/json.', mimeType: 'application/schema+json' },
	{ uri: 'schemd://reference/descriptor.json', name: 'schemd language descriptor', description: 'Frozen component, port, fence, connection, placement, and math metadata.', mimeType: 'application/json' },
	{ uri: 'ui://schemd/preview.html', name: 'schemd interactive viewer', description: 'Self-contained HTML preview pane supporting zoom and full-mode hover inspection.', mimeType: 'text/html' }
]);

const PROMPTS: readonly McpPromptDefinition[] = Object.freeze([
	{
		name: 'design_circuit',
		description: 'Guide an agent to author, auto-layout, verify, and render a schemd diagram.',
		arguments: [
			{ name: 'description', description: 'Circuit or diagram specification.', required: true },
			{ name: 'domain', description: 'Optional domain: electrical, digital, quantum, or uml.' }
		]
	},
	{
		name: 'repair_schematic',
		description: 'Guide an agent to diagnose and fix compiler errors, DRC issues, and label overlaps in schemd source.',
		arguments: [{ name: 'source', description: 'Existing schemd DSL source.', required: true }]
	},
	{
		name: 'explain_svg',
		description: 'Decompile a full-mode schemd SVG and explain its exact netlist without guessing.',
		arguments: [{ name: 'svg', description: 'Full-mode SVG generated by @schemd/core.', required: true }]
	}
]);

const okResult = (payload: Readonly<Record<string, unknown>>): McpToolResult => ({
	content: [{ type: 'text', text: JSON.stringify(payload) }],
	structuredContent: payload
});

const errResult = (payload: Readonly<Record<string, unknown>>): McpToolResult => ({
	content: [{ type: 'text', text: JSON.stringify(payload) }],
	structuredContent: payload,
	isError: true
});

const standardError = (message: string): McpToolResult =>
	errResult({ ok: false, error: message, issues: [{ path: '/fence/standard', message }] });

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

interface EditIssue {
	readonly path: string;
	readonly message: string;
}

const typeName = (value: unknown): string => {
	if (value === null) return 'null';
	if (Array.isArray(value)) return 'array';
	return typeof value === 'number' && !Number.isFinite(value) ? String(value) : typeof value;
};

const isColor = (value: string): boolean => {
	// Core trims a color before reading it, so a line break at either end needs its own check.
	if (/[\n\r\u2028\u2029]/.test(value)) return false;
	try {
		parseSchematicColor(value);
		return true;
	} catch {
		return false;
	}
};

function validateField(value: unknown, schema: FieldSchema, path: string, issues: EditIssue[]): void {
	const types = [schema.type].flat();
	if (!types.includes(typeName(value))) {
		issues.push({ path, message: `Expected ${types.join(' or ')}, received ${typeName(value)}.` });
	} else if (typeof value === 'string') {
		const valid = schema === COLOR ? isColor(value) : schema.pattern === undefined || new RegExp(schema.pattern, 'u').test(value);
		if (!valid) issues.push({ path, message: `Invalid value. ${schema.description}` });
	} else if (Array.isArray(value)) {
		value.forEach((item, i) => validateField(item, schema.items!, `${path}/${i}`, issues));
	} else if (isObj(value)) {
		for (const key of schema.required ?? []) {
			if (value[key] === undefined) issues.push({ path: `${path}/${key}`, message: `${key} is required.` });
		}
		for (const [key, item] of Object.entries(value)) {
			if (item === undefined) continue;
			const known = schema.properties !== undefined && Object.hasOwn(schema.properties, key);
			const field = known ? schema.properties[key] : schema.additionalProperties;
			if (!field || (schema.propertyNames !== undefined && !new RegExp(schema.propertyNames.pattern, 'u').test(key))) {
				issues.push({ path: `${path}/${key}`, message: `Unknown property "${key}".` });
			} else {
				validateField(item, field, `${path}/${key}`, issues);
			}
		}
	}
}

/** Core applies edits without checking them, so nothing may reach it that the input schema does not allow. */
function validateEdits(edits: readonly unknown[]): readonly EditIssue[] {
	const issues: EditIssue[] = [];
	edits.forEach((edit, i) => {
		const path = `/edits/${i}`;
		if (!isObj(edit)) {
			issues.push({ path, message: `Expected object, received ${typeName(edit)}.` });
		} else if (typeof edit.op !== 'string' || !Object.hasOwn(EDIT_SCHEMAS, edit.op)) {
			issues.push({ path: `${path}/op`, message: `op must be one of: ${Object.keys(EDIT_SCHEMAS).join(', ')}.` });
		} else {
			validateField(edit, EDIT_SCHEMAS[edit.op as SchematicSourceEdit['op']], path, issues);
		}
	});
	return issues;
}

type McpFence = SchematicFence & { readonly standard?: 'ieee' | 'iec' };

const buildFence = (raw: unknown, limits: SchematicLimitOptions, standard: McpFence['standard']): McpFence => {
	const f = isObj(raw) ? raw : {};
	const title = typeof f.title === 'string' && f.title.length > 0 ? f.title : 'Schematic';
	const bounds: NonNullable<SchematicFence['bounds']> = f.bounds === 'auto' || isObj(f.bounds) ? (f.bounds as NonNullable<SchematicFence['bounds']>) : 'auto';
	const labels = typeof f.labels === 'string' ? (f.labels as SchematicFence['labels']) : undefined;
	return {
		title,
		bounds,
		limits,
		...(labels === undefined ? {} : { labels }),
		...(standard === undefined ? {} : { standard })
	};
};

const readResource = (uri: string): { readonly uri: string; readonly mimeType: string; readonly text: string } | undefined => {
	switch (uri) {
		case 'schemd://reference/grammar.ebnf':
			return { uri, mimeType: 'text/plain', text: buildSchemdEbnf() };
		case 'schemd://reference/grammar.gbnf':
			return { uri, mimeType: 'text/plain', text: buildSchemdGbnf() };
		case 'schemd://reference/schema.json':
			return { uri, mimeType: 'application/schema+json', text: JSON.stringify(documentSchema(), null, 2) };
		case 'schemd://reference/descriptor.json':
			return { uri, mimeType: 'application/json', text: JSON.stringify(SCHEMATIC_LANGUAGE_DESCRIPTOR) };
		case 'ui://schemd/preview.html':
			return { uri, mimeType: 'text/html', text: PREVIEW_HTML };
		default:
			return undefined;
	}
};

const getPrompt = (name: string, args: Readonly<Record<string, unknown>>): { readonly description: string; readonly messages: readonly { readonly role: 'user'; readonly content: { readonly type: 'text'; readonly text: string } }[] } | undefined => {
	if (name === 'design_circuit') {
		const desc = String(args.description ?? '');
		const domain = typeof args.domain === 'string' ? ` (${args.domain})` : '';
		return {
			description: 'Design and verify a schemd diagram.',
			messages: [{ role: 'user', content: { type: 'text', text: `Design a schemd diagram${domain} for: ${desc}. Query schemd_schema if unsure about ports, emit coordinate-free DSL or run schemd_layout, verify zero diagnostics and zero label overlaps with schemd_inspect, then compile with schemd_compile.` } }]
		};
	}
	if (name === 'repair_schematic') {
		const src = String(args.source ?? '');
		return {
			description: 'Repair a schemd document using structured diagnostics.',
			messages: [{ role: 'user', content: { type: 'text', text: `Call schemd_diagnose on the following schemd source, apply minimal fixes via schemd_patch until diagnostics and labelOverlaps are empty, and return the repaired DSL:\n\n${src}` } }]
		};
	}
	if (name === 'explain_svg') {
		const svg = String(args.svg ?? '');
		return {
			description: 'Recover and explain a full-mode schemd SVG.',
			messages: [{ role: 'user', content: { type: 'text', text: `Call schemd_decompile on the SVG below, then call schemd_describe and schemd_inspect on the recovered DSL to explain its exact connectivity (mentioning any lost metadata):\n\n${svg}` } }]
		};
	}
	return undefined;
};

/** Create a runtime-agnostic `@schemd/mcp` server instance. */
export function createSchemdMcpServer(serverOptions: SchemdMcpServerOptions = {}): SchemdMcpServer {
	const limits: SchematicLimitOptions = { ...DEFAULT_MCP_LIMITS, ...serverOptions.limits };

	const callTool = (name: string, args: Readonly<Record<string, unknown>> = {}): McpToolResult => {
		const fromJson = name === 'schemd_from_json';
		const rawFence = fromJson && isObj(args.document) ? args.document.fence : args.fence;
		const standard = isObj(rawFence) ? rawFence.standard : undefined;
		if (standard !== undefined && standard !== 'ieee' && standard !== 'iec') {
			return standardError('fence.standard must be ieee or iec.');
		}
		if (standard !== undefined && !CORE_STANDARD) {
			return standardError('fence.standard requires @schemd/core >= 1.7.0.');
		}
		if (standard !== undefined && fromJson && !JSON_STANDARD) {
			return standardError('JSON fence.standard requires @schemd/json >= 0.1.1.');
		}
		const fence = buildFence(rawFence, limits, standard);
		switch (name) {
			case 'schemd_schema': {
				if (typeof args.kind === 'string') {
					if (!Object.hasOwn(SCHEMATIC_COMPONENT_SCHEMAS, args.kind)) {
						return errResult({ error: `Unknown component kind "${args.kind}".`, validKinds: COMPONENT_KINDS });
					}
					const schema = SCHEMATIC_COMPONENT_SCHEMAS[args.kind as keyof typeof SCHEMATIC_COMPONENT_SCHEMAS];
					const opts = isObj(args.options) ? (args.options as Record<string, string>) : undefined;
					try {
						const ports = args.kind === 'ic' && opts === undefined ? [] : describeComponentPorts(args.kind, opts);
						return okResult({ schema, ports });
					} catch (error) {
						return errResult({ error: (error as Error).message, schema });
					}
				}
				if (typeof args.section === 'string') {
					switch (args.section) {
						case 'ebnf': return okResult({ section: 'ebnf', text: buildSchemdEbnf() });
						case 'gbnf': return okResult({ section: 'gbnf', text: buildSchemdGbnf() });
						case 'json-schema': return okResult({ section: 'json-schema', schema: documentSchema() });
						case 'fence': return okResult({ section: 'fence', data: SCHEMATIC_LANGUAGE_DESCRIPTOR.fence });
						case 'placement': return okResult({ section: 'placement', data: SCHEMATIC_LANGUAGE_DESCRIPTOR.placement });
						case 'connection': return okResult({ section: 'connection', data: SCHEMATIC_LANGUAGE_DESCRIPTOR.connection });
						case 'math': return okResult({ section: 'math', data: SCHEMATIC_LANGUAGE_DESCRIPTOR.math });
						case 'limits': return okResult({ section: 'limits', data: SCHEMATIC_LANGUAGE_DESCRIPTOR.limits });
						case 'colors': return okResult({ section: 'colors', data: SCHEMATIC_LANGUAGE_DESCRIPTOR.colors });
						case 'subcircuit': return okResult({ section: 'subcircuit', data: SCHEMATIC_LANGUAGE_DESCRIPTOR.subcircuit });
						default: return errResult({ error: `Unknown schema section "${args.section}".` });
					}
				}
				const family = typeof args.family === 'string' ? args.family : undefined;
				const kinds = family === undefined ? [...COMPONENT_KINDS] : COMPONENT_KINDS.filter((k) => SCHEMATIC_COMPONENT_SCHEMAS[k].family === family);
				return okResult({ version: SCHEMATIC_LANGUAGE_DESCRIPTOR.version, count: kinds.length, kinds });
			}

			case 'schemd_compile': {
				if (typeof args.source !== 'string') return errResult({ error: 'source must be a string.' });
				let source = args.source;
				if (args.autoLayout === true) {
					const laid = layoutSchematic(source, { fence });
					if (!laid.ok) return errResult({ ok: false, diagnostics: laid.diagnostics });
					source = laid.source;
				}
				const diags = diagnoseSchematicStructured(source, fence);
				if (diags.length > 0) return errResult({ ok: false, diagnostics: diags });
				try {
					const mode = typeof args.mode === 'string' ? (args.mode as SchemdOutputMode) : 'full';
					const compiled = compileSchematic(source, {
						...fence,
						mode,
						...(typeof args.idPrefix === 'string' ? { idPrefix: args.idPrefix } : {})
					});
					return okResult({
						ok: true,
						source,
						svg: compiled.svg,
						sheet: compiled.sheet,
						metrics: compiled.metrics,
						placements: compiled.placements,
						routing: compiled.routing,
						...(args.includeSourceMap === true ? { sourceMap: schematicSourceMap(compiled.document) } : {})
					});
				} catch (error) {
					return errResult({ ok: false, diagnostics: [classifyDiagnostic(error as Error)] });
				}
			}

			case 'schemd_diagnose': {
				const audited = auditSchematic(args.source, fence);
				if (!audited.ok) return okResult({ ok: false, diagnostics: audited.diagnostics, labelOverlaps: [] });
				return okResult({ ok: true, diagnostics: [], labelOverlaps: audited.labelOverlaps });
			}

			case 'schemd_inspect': {
				const audited = auditSchematic(args.source, fence);
				return audited.ok ? okResult(audited as unknown as Record<string, unknown>) : errResult(audited as unknown as Record<string, unknown>);
			}

			case 'schemd_describe': {
				if (typeof args.source !== 'string') return errResult({ error: 'source must be a string.' });
				const diags = diagnoseSchematicStructured(args.source, fence);
				if (diags.length > 0) return errResult({ ok: false, diagnostics: diags });
				const doc = parseSchematic(args.source, fence);
				return okResult({ ok: true, description: describeSchematic(doc) });
			}

			case 'schemd_snapshot': {
				if (typeof args.source !== 'string') return errResult({ error: 'source must be a string.' });
				const diags = diagnoseSchematicStructured(args.source, fence);
				if (diags.length > 0) return errResult({ ok: false, diagnostics: diags });
				const doc = parseSchematic(args.source, fence);
				return okResult({ ok: true, snapshot: snapshotSchematic(doc, fence) });
			}

			case 'schemd_decompile': {
				if (typeof args.svg !== 'string') return errResult({ error: 'svg must be a string.' });
				try {
					const recovered = parseSchematicSvg(args.svg);
					return okResult({ ok: true, ...recovered });
				} catch (error) {
					return errResult({ ok: false, error: (error as Error).message });
				}
			}

			case 'schemd_from_json': {
				const defaultColor = typeof args.defaultColor === 'string' ? args.defaultColor : undefined;
				if (args.compile === false) {
					const lowered = jsonToSchemd(args.document, defaultColor === undefined ? {} : { defaultColor });
					return lowered.ok ? okResult(lowered as unknown as Record<string, unknown>) : errResult(lowered as unknown as Record<string, unknown>);
				}
				const mode = typeof args.mode === 'string' ? (args.mode as SchemdOutputMode) : 'full';
				const res = compileSchemdJson(args.document, {
					limits,
					mode,
					...(defaultColor === undefined ? {} : { defaultColor })
				});
				return res.ok ? okResult(res as unknown as Record<string, unknown>) : errResult(res as unknown as Record<string, unknown>);
			}

			case 'schemd_layout': {
				if (typeof args.source !== 'string') return errResult({ error: 'source must be a string.' });
				const res = layoutSchematic(args.source, {
					fence,
					...(typeof args.columnGap === 'number' ? { columnGap: args.columnGap } : {}),
					...(typeof args.rowGap === 'number' ? { rowGap: args.rowGap } : {}),
					...(typeof args.autoOrient === 'boolean' ? { autoOrient: args.autoOrient } : {}),
					...(typeof args.resolveLabels === 'boolean' ? { resolveLabels: args.resolveLabels } : {})
				});
				return res.ok ? okResult(res as unknown as Record<string, unknown>) : errResult(res as unknown as Record<string, unknown>);
			}

			case 'schemd_patch': {
				if (typeof args.source !== 'string' || !Array.isArray(args.edits)) {
					return errResult({ error: 'source (string) and edits (array) are required.' });
				}
				const issues = validateEdits(args.edits);
				if (issues.length > 0) {
					return errResult({ ok: false, error: `Invalid edit at ${issues[0]!.path}: ${issues[0]!.message}`, issues });
				}
				try {
					const source = patchSchematicSource(args.source, args.edits as readonly SchematicSourceEdit[]);
					const audited = auditSchematic(source, fence);
					return okResult({ source, ...audited });
				} catch (error) {
					return errResult({ ok: false, error: (error as Error).message });
				}
			}

			default:
				return errResult({ error: `Unknown tool "${name}".` });
		}
	};

	const handleMessage = (raw: unknown): JsonRpcResponse | undefined => {
		if (!isObj(raw) || raw.jsonrpc !== '2.0' || typeof raw.method !== 'string') {
			return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' } };
		}
		if (raw.id === undefined) return undefined; // JSON-RPC notification
		const id = raw.id as string | number | null;
		const params = isObj(raw.params) ? raw.params : {};

		switch (raw.method) {
			case 'initialize': {
				const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : SUPPORTED_PROTOCOL_VERSIONS[0];
				const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
					? requested
					: SUPPORTED_PROTOCOL_VERSIONS[0];
				return {
					jsonrpc: '2.0',
					id,
					result: {
						protocolVersion,
						serverInfo: SERVER_INFO,
						capabilities: { tools: {}, resources: {}, prompts: {} }
					}
				};
			}
			case 'ping':
				return { jsonrpc: '2.0', id, result: {} };
			case 'tools/list':
				return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
			case 'tools/call': {
				if (typeof params.name !== 'string') {
					return { jsonrpc: '2.0', id, error: { code: -32602, message: 'tools/call requires a string name.' } };
				}
				const toolArgs = isObj(params.arguments) ? params.arguments : {};
				return { jsonrpc: '2.0', id, result: callTool(params.name, toolArgs) };
			}
			case 'resources/list':
				return { jsonrpc: '2.0', id, result: { resources: RESOURCES } };
			case 'resources/read': {
				if (typeof params.uri !== 'string') {
					return { jsonrpc: '2.0', id, error: { code: -32602, message: 'resources/read requires a string uri.' } };
				}
				const found = readResource(params.uri);
				if (found === undefined) {
					return { jsonrpc: '2.0', id, error: { code: -32002, message: `Resource not found: ${params.uri}` } };
				}
				return { jsonrpc: '2.0', id, result: { contents: [found] } };
			}
			case 'prompts/list':
				return { jsonrpc: '2.0', id, result: { prompts: PROMPTS } };
			case 'prompts/get': {
				if (typeof params.name !== 'string') {
					return { jsonrpc: '2.0', id, error: { code: -32602, message: 'prompts/get requires a string name.' } };
				}
				const promptArgs = isObj(params.arguments) ? params.arguments : {};
				const prompt = getPrompt(params.name, promptArgs);
				if (prompt === undefined) {
					return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown prompt: ${params.name}` } };
				}
				return { jsonrpc: '2.0', id, result: prompt };
			}
			default:
				return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${raw.method}` } };
		}
	};

	const handleLine = (line: string): string | undefined => {
		const trimmed = line.trim();
		if (trimmed === '') return undefined;
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			return JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: invalid JSON.' } });
		}
		const response = handleMessage(parsed);
		return response === undefined ? undefined : JSON.stringify(response);
	};

	return { tools: TOOLS, resources: RESOURCES, prompts: PROMPTS, callTool, handleMessage, handleLine };
}

/** Minimal stream interfaces compatible with Node.js `process.stdin` / `process.stdout`. */
export interface LineReadable {
	on(event: 'data', listener: (chunk: string | Uint8Array) => void): unknown;
	on(event: 'end', listener: () => void): unknown;
}

export interface LineWritable {
	write(chunk: string): unknown;
}

/** Attach a newline-delimited JSON-RPC stdio transport to a {@link SchemdMcpServer}. */
export function attachStdioTransport(server: SchemdMcpServer, input: LineReadable, output: LineWritable): void {
	const decoder = new TextDecoder();
	let buffer = '';
	const flushLine = (line: string): void => {
		const reply = server.handleLine(line);
		if (reply !== undefined) output.write(`${reply}\n`);
	};
	input.on('data', (chunk) => {
		buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
		let nl = buffer.indexOf('\n');
		while (nl >= 0) {
			flushLine(buffer.slice(0, nl));
			buffer = buffer.slice(nl + 1);
			nl = buffer.indexOf('\n');
		}
	});
	input.on('end', () => {
		if (buffer.length > 0) flushLine(buffer);
		buffer = '';
	});
}
