import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
	attachStdioTransport,
	createSchemdMcpServer,
	PREVIEW_HTML,
	SERVER_INFO,
	SUPPORTED_PROTOCOL_VERSIONS
} from '../src/index.js';

const SAMPLE = [
	'source:V1 "5 V" at (80, 120) #blue [type=battery]',
	'resistor:R1 "1 k\\Omega" right-of V1 by 160 #amber',
	'ground:G1 below R1 by 120 #slate',
	'V1.positive -> R1.in #blue [ortho]',
	'R1.out -> G1.in #amber [ortho]',
	'V1.negative -> G1.in #slate [ortho]'
].join('\n');

describe('@schemd/mcp', () => {
	it('handles MCP lifecycle, resources, prompts, notifications, and protocol errors', () => {
		const server = createSchemdMcpServer();
		expect(server.tools).toHaveLength(10);
		expect(server.resources).toHaveLength(5);
		expect(server.prompts).toHaveLength(3);

		// Initialize (supported + unsupported fallback)
		const init = server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
		expect((init?.result as { protocolVersion: string; serverInfo: typeof SERVER_INFO })).toMatchObject({
			protocolVersion: '2024-11-05',
			serverInfo: SERVER_INFO
		});
		const initFallback = server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
		expect((initFallback?.result as { protocolVersion: string }).protocolVersion).toBe(SUPPORTED_PROTOCOL_VERSIONS[0]);
		const initDefault = server.handleMessage({ jsonrpc: '2.0', id: 3, method: 'initialize' });
		expect((initDefault?.result as { protocolVersion: string }).protocolVersion).toBe(SUPPORTED_PROTOCOL_VERSIONS[0]);

		// Notification returns undefined
		expect(server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeUndefined();
		expect(server.handleMessage({ jsonrpc: '2.0', id: 4, method: 'ping' })?.result).toEqual({});
		expect((server.handleMessage({ jsonrpc: '2.0', id: 5, method: 'tools/list' })?.result as { tools: unknown[] }).tools).toHaveLength(10);
		expect((server.handleMessage({ jsonrpc: '2.0', id: 6, method: 'resources/list' })?.result as { resources: unknown[] }).resources).toHaveLength(5);
		expect((server.handleMessage({ jsonrpc: '2.0', id: 7, method: 'prompts/list' })?.result as { prompts: unknown[] }).prompts).toHaveLength(3);

		// Read every resource + missing resource + invalid params
		for (const res of server.resources) {
			const r = server.handleMessage({ jsonrpc: '2.0', id: res.uri, method: 'resources/read', params: { uri: res.uri } });
			const contents = (r?.result as { contents: { text: string; mimeType: string }[] }).contents;
			expect(contents[0]?.mimeType).toBe(res.mimeType);
			expect(contents[0]?.text.length).toBeGreaterThan(20);
		}
		expect(PREVIEW_HTML).toContain('data-node-id');
		expect(server.handleMessage({ jsonrpc: '2.0', id: 8, method: 'resources/read', params: { uri: 'schemd://nope' } })?.error?.code).toBe(-32002);
		expect(server.handleMessage({ jsonrpc: '2.0', id: 9, method: 'resources/read' })?.error?.code).toBe(-32602);

		// Get every prompt + missing + invalid params
		expect(server.handleMessage({ jsonrpc: '2.0', id: 10, method: 'prompts/get', params: { name: 'design_circuit', arguments: { description: 'RC filter', domain: 'electrical' } } })?.result).toBeDefined();
		expect(server.handleMessage({ jsonrpc: '2.0', id: 11, method: 'prompts/get', params: { name: 'design_circuit' } })?.result).toBeDefined();
		expect(server.handleMessage({ jsonrpc: '2.0', id: 12, method: 'prompts/get', params: { name: 'repair_schematic', arguments: { source: SAMPLE } } })?.result).toBeDefined();
		expect(server.handleMessage({ jsonrpc: '2.0', id: 13, method: 'prompts/get', params: { name: 'repair_schematic' } })?.result).toBeDefined();
		expect(server.handleMessage({ jsonrpc: '2.0', id: 14, method: 'prompts/get', params: { name: 'explain_svg', arguments: { svg: '<svg/>' } } })?.result).toBeDefined();
		expect(server.handleMessage({ jsonrpc: '2.0', id: 15, method: 'prompts/get', params: { name: 'explain_svg' } })?.result).toBeDefined();
		expect(server.handleMessage({ jsonrpc: '2.0', id: 16, method: 'prompts/get', params: { name: 'nope' } })?.error?.code).toBe(-32602);
		expect(server.handleMessage({ jsonrpc: '2.0', id: 17, method: 'prompts/get' })?.error?.code).toBe(-32602);

		// Invalid requests / methods / tools/call
		expect(server.handleMessage(null)?.error?.code).toBe(-32600);
		expect(server.handleMessage({ jsonrpc: '2.0', id: 18, method: 'unknown/method' })?.error?.code).toBe(-32601);
		expect(server.handleMessage({ jsonrpc: '2.0', id: 19, method: 'tools/call' })?.error?.code).toBe(-32602);
		expect(server.handleMessage({ jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'schemd_schema' } })?.result).toBeDefined();
		expect(server.handleLine('   ')).toBeUndefined();
		expect(server.handleLine('{bad json')).toContain('-32700');
		expect(server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))).toBeUndefined();
	});

	it('executes all 10 tools across valid and error paths', () => {
		const server = createSchemdMcpServer();

		// schemd_schema
		expect(server.callTool('schemd_schema').structuredContent.count).toBeGreaterThan(50);
		expect(server.callTool('schemd_schema', { family: 'quantum' }).structuredContent.kinds).toContain('cnot');
		expect(server.callTool('schemd_schema', { kind: 'ic' }).structuredContent.ports).toEqual([]);
		expect(server.callTool('schemd_schema', { kind: 'ic', options: { left: 'a,b', right: 'y' } }).structuredContent.ports).toEqual(['a', 'b', 'y']);
		expect(server.callTool('schemd_schema', { kind: 'resistor', options: { type: 'bogus' } }).isError).toBe(true);
		expect(server.callTool('schemd_schema', { kind: 'nope' }).isError).toBe(true);
		for (const section of ['ebnf', 'gbnf', 'json-schema', 'fence', 'placement', 'connection', 'math', 'limits', 'colors', 'subcircuit']) {
			expect(server.callTool('schemd_schema', { section }).isError).toBeUndefined();
		}
		expect(server.callTool('schemd_schema', { section: 'nope' }).isError).toBe(true);

		// schemd_compile
		const compiled = server.callTool('schemd_compile', {
			source: SAMPLE,
			fence: { title: 'Test', bounds: 'auto', labels: 'both' },
			mode: 'full',
			idPrefix: 'p',
			includeSourceMap: true
		});
		expect(compiled.isError).toBeUndefined();
		const svg = compiled.structuredContent.svg as string;
		expect(svg).toContain('<svg');
		expect(compiled.structuredContent.sourceMap).toBeDefined();

		expect(server.callTool('schemd_compile', { source: 'resistor:R1 #amber\nresistor:R2 #amber\nR1.out -> R2.in #amber [ortho]', autoLayout: true }).isError).toBeUndefined();
		expect(server.callTool('schemd_compile', { source: 'bad line', autoLayout: true }).isError).toBe(true);
		expect(server.callTool('schemd_compile', { source: 'resistor:R1 #amber\nR1.bad -> R1.in #amber' }).isError).toBe(true);
		expect(server.callTool('schemd_compile', { source: SAMPLE, mode: 'invalid-mode' }).isError).toBe(true);
		expect(server.callTool('schemd_compile', { source: 42 }).isError).toBe(true);

		// schemd_diagnose & schemd_inspect
		expect(server.callTool('schemd_diagnose', { source: SAMPLE }).structuredContent.ok).toBe(true);
		expect(server.callTool('schemd_diagnose', { source: 'bad' }).structuredContent.ok).toBe(false);
		expect(server.callTool('schemd_inspect', { source: SAMPLE }).structuredContent.ok).toBe(true);
		expect(server.callTool('schemd_inspect', { source: 'bad' }).isError).toBe(true);

		// schemd_describe & schemd_snapshot
		expect(server.callTool('schemd_describe', { source: SAMPLE }).structuredContent.ok).toBe(true);
		expect(server.callTool('schemd_describe', { source: 'bad' }).isError).toBe(true);
		expect(server.callTool('schemd_describe', { source: 1 }).isError).toBe(true);
		expect(server.callTool('schemd_snapshot', { source: SAMPLE }).structuredContent.snapshot).toContain('component V1');
		expect(server.callTool('schemd_snapshot', { source: 'bad' }).isError).toBe(true);
		expect(server.callTool('schemd_snapshot', { source: 1 }).isError).toBe(true);

		// schemd_decompile
		expect(server.callTool('schemd_decompile', { svg }).structuredContent.ok).toBe(true);
		expect(server.callTool('schemd_decompile', { svg: 'not svg' }).isError).toBe(true);
		expect(server.callTool('schemd_decompile', { svg: 1 }).isError).toBe(true);

		// schemd_from_json
		const doc = { components: [{ kind: 'resistor', id: 'R1', at: { x: 100, y: 100 } }] };
		expect(server.callTool('schemd_from_json', { document: doc, compile: false, defaultColor: '#amber' }).structuredContent.ok).toBe(true);
		expect(server.callTool('schemd_from_json', { document: doc, compile: false }).structuredContent.ok).toBe(true);
		expect(server.callTool('schemd_from_json', { document: {}, compile: false }).isError).toBe(true);
		expect(server.callTool('schemd_from_json', { document: doc, mode: 'default', defaultColor: '#blue' }).structuredContent.ok).toBe(true);
		expect(server.callTool('schemd_from_json', { document: doc }).structuredContent.ok).toBe(true);
		expect(server.callTool('schemd_from_json', { document: {} }).isError).toBe(true);

		// schemd_layout
		expect(server.callTool('schemd_layout', { source: 'resistor:R1 #amber\nresistor:R2 #amber\nR1.out -> R2.in #amber [ortho]', columnGap: 90, rowGap: 80, autoOrient: false, resolveLabels: false }).structuredContent.ok).toBe(true);
		expect(server.callTool('schemd_layout', { source: 'resistor:R1 #amber' }).structuredContent.ok).toBe(true);
		expect(server.callTool('schemd_layout', { source: 'bad' }).isError).toBe(true);
		expect(server.callTool('schemd_layout', { source: 1 }).isError).toBe(true);

		// schemd_patch
		const patched = server.callTool('schemd_patch', {
			source: 'resistor:R1 "1 k" at (100, 100) #amber\n',
			edits: [{ op: 'set-label', id: 'R1', label: '2 k' }]
		});
		expect(patched.structuredContent.source).toContain('"2 k"');
		expect(server.callTool('schemd_patch', { source: 'resistor:R1 #amber', edits: [{ op: 'move-component', id: 'MISSING', x: 0, y: 0 }] }).isError).toBe(true);
		expect(server.callTool('schemd_patch', { source: 1, edits: [] }).isError).toBe(true);

		// Unknown tool & fixed bounds fence
		expect(server.callTool('schemd_compile', { source: 'resistor:R1 at (100, 100) #amber', fence: { bounds: { width: 300, height: 200 } } }).isError).toBeUndefined();
		expect(server.callTool('no_such_tool').isError).toBe(true);
		expect(server.handleMessage({ jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'schemd_schema', arguments: { family: 'uml' } } })?.result).toBeDefined();
	});

	describe('schemd_patch edits', () => {
		const source = 'resistor:R1 "1 k" at (100, 100) #amber\nresistor:R2 at (300, 100) #amber\nR1.out -> R2.in #amber\n';
		const patch = (edit: unknown) => createSchemdMcpServer().callTool('schemd_patch', { source, edits: [edit] });
		const component = { op: 'add-component', kind: 'resistor', id: 'R3', color: '#blue' };
		const connection = { op: 'add-connection', from: 'R1.in', to: 'R2.out', color: '#blue' };
		const injected = '#blue\rground:G9 at (400,400) #red';

		it.each([
			[component, 'resistor:R3 #blue'],
			[{ ...component, label: '3 k', at: { x: 500, y: 100 }, options: { type: 'variable', orientation: 'down' } }, 'resistor:R3 "3 k" at (500, 100) #blue [type=variable orientation=down]'],
			[{ ...component, kind: 'port', options: { width: 1 } }, 'port:R3 #blue [width=1]'],
			[{ op: 'move-component', id: 'R1', x: 120.5, y: 80 }, 'resistor:R1 "1 k" at (120.5, 80) #amber'],
			[{ op: 'set-label', id: 'R1', label: '2 k' }, 'resistor:R1 "2 k" at (100, 100) #amber'],
			[{ op: 'set-label', id: 'R1' }, 'resistor:R1 at (100, 100) #amber'],
			// A property explicitly set to undefined is the same as one left out.
			[{ op: 'set-label', id: 'R1', label: undefined }, 'resistor:R1 at (100, 100) #amber'],
			[{ op: 'set-option', id: 'R2', key: 'type', value: 'variable' }, 'resistor:R2 at (300, 100) #amber [type=variable]'],
			[{ op: 'set-option', id: 'R2', key: 'type' }, 'resistor:R2 at (300, 100) #amber'],
			[{ ...connection, options: ['ortho', 'net=N1', 'label="supply rail"'] }, 'R1.in -> R2.out #blue [ortho net=N1 label="supply rail"]']
		])('applies %j', (edit, line) => {
			const result = patch(edit);
			expect(result.isError).toBeUndefined();
			expect(result.structuredContent.ok).toBe(true);
			expect((result.structuredContent.source as string).split('\n')).toContain(line);
		});

		it('applies both removals', () => {
			expect(patch({ op: 'remove-connection', from: 'R1.out', to: 'R2.in' }).structuredContent.source).not.toContain('->');
			expect(patch({ op: 'remove-component', id: 'R2' }).structuredContent.source).toBe('resistor:R1 "1 k" at (100, 100) #amber\n');
			expect(patch({ op: 'remove-component', id: 'R2', removeConnections: false }).structuredContent.source).toContain('R1.out -> R2.in');
		});

		it.each([
			[{ op: 'zap' }, '/op'],
			[{ op: 'toString' }, '/op'],
			[{ op: 1 }, '/op'],
			[{}, '/op'],
			[null, ''],
			[['move-component'], ''],
			[{ op: 'move-component', id: 'R1', x: 'a', y: 1 }, '/x'],
			[{ op: 'move-component', id: 'R1', x: 1, y: null }, '/y'],
			[{ op: 'move-component', id: 'R1', x: 1, y: Number.NaN }, '/y'],
			[{ op: 'move-component', id: 'R1', x: Number.POSITIVE_INFINITY, y: 1 }, '/x'],
			[{ op: 'move-component', id: 'R1', x: 1 }, '/y'],
			[{ op: 'move-component', id: 'R1', x: 1, y: 1, at: { x: 1, y: 1 } }, '/at'],
			[{ op: 'move-component', id: 'R1 ', x: 1, y: 1 }, '/id'],
			[{ op: 'remove-component', id: 'R1', removeConnections: 'no' }, '/removeConnections'],
			[{ op: 'set-label', id: 'R1', label: null }, '/label'],
			[{ op: 'set-label', id: 'R1', label: 'a"b' }, '/label'],
			[{ op: 'set-label', id: 'R1', label: 'a\rb' }, '/label'],
			[{ op: 'set-label', id: 'R1', label: 'a\n' }, '/label'],
			[{ op: 'set-option', id: 'R1', key: 'BAD', value: 1 }, '/key'],
			[{ op: 'set-option', id: 'R1', key: 'type', value: 'a\u2028b' }, '/value'],
			[{ op: 'set-option', id: 'R1', key: 'type', value: true }, '/value'],
			[{ ...component, kind: 'resistor:R9' }, '/kind'],
			[{ ...component, color: undefined }, '/color'],
			[{ ...component, color: injected }, '/color'],
			[{ ...component, color: '#blue\r' }, '/color'],
			[{ ...component, color: '#blue [orientation=down]' }, '/color'],
			[{ ...component, at: { x: 1 } }, '/at/y'],
			[{ ...component, at: { x: 1, y: 1, z: 1 } }, '/at/z'],
			[{ ...component, options: { type: ['fixed'] } }, '/options/type'],
			[{ ...component, options: { 'type=fixed orientation': 'down' } }, '/options/type=fixed orientation'],
			[{ ...component, constructor: 'x' }, '/constructor'],
			[{ ...connection, from: 'R1' }, '/from'],
			[{ ...connection, color: injected }, '/color'],
			[{ ...connection, options: 'ortho' }, '/options'],
			[{ ...connection, options: ['ortho', `ortho]${injected}`] }, '/options/1'],
			[{ op: 'remove-connection', from: 'R1.out' }, '/to']
		])('rejects %j at %s', (edit, path) => {
			const result = patch(edit);
			expect(result).toMatchObject({ isError: true, structuredContent: { ok: false, issues: [{ path: `/edits/0${path}` }] } });
			expect(result.structuredContent.issues).toHaveLength(1);
			expect(result.structuredContent.error).toContain(`/edits/0${path}`);
			expect(result.structuredContent.source).toBeUndefined();
		});

		it('applies nothing when any edit is invalid, and reports every invalid edit', () => {
			const edits = [{ op: 'set-label', id: 'R1', label: 'new' }, { op: 'zap' }, { op: 'move-component', id: 'R1', x: 'a', y: 'b' }];
			const result = createSchemdMcpServer().handleMessage({
				jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'schemd_patch', arguments: { source, edits } }
			})?.result;
			expect(result).toMatchObject({
				isError: true,
				structuredContent: { issues: [{ path: '/edits/1/op' }, { path: '/edits/2/x' }, { path: '/edits/2/y' }] }
			});
			expect(JSON.stringify(result)).not.toContain('resistor:R1');
		});

		it('describes every operation in the input schema', () => {
			const tool = createSchemdMcpServer().tools.find((entry) => entry.name === 'schemd_patch')!;
			const { edits } = tool.inputSchema.properties as {
				edits: { items: { oneOf: { required: string[]; properties: { op: { const: string } }; additionalProperties: boolean }[] } };
			};
			expect(Object.fromEntries(edits.items.oneOf.map((edit) => [edit.properties.op.const, edit.required]))).toEqual({
				'add-component': ['op', 'kind', 'id', 'color'],
				'remove-component': ['op', 'id'],
				'move-component': ['op', 'id', 'x', 'y'],
				'set-label': ['op', 'id'],
				'set-option': ['op', 'id', 'key'],
				'add-connection': ['op', 'from', 'to', 'color'],
				'remove-connection': ['op', 'from', 'to']
			});
			expect(edits.items.oneOf.every((edit) => edit.additionalProperties === false)).toBe(true);
		});
	});

	it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty'])('treats the inherited name %s as an unknown component kind', (kind) => {
		expect(createSchemdMcpServer().callTool('schemd_schema', { kind })).toMatchObject({
			isError: true,
			structuredContent: { error: `Unknown component kind "${kind}".`, validKinds: expect.arrayContaining(['resistor']) }
		});
	});

	it('rejects invalid standards in direct calls and JSON-RPC before invoking core', () => {
		const server = createSchemdMcpServer();
		for (const standard of [null, false, 1, {}, [], '', 'bogus']) {
			const args = { source: SAMPLE, fence: { standard } };
			const error = { isError: true, structuredContent: { ok: false, issues: [{ path: '/fence/standard' }] } };
			expect(server.callTool('schemd_diagnose', args)).toMatchObject(error);
			expect(server.handleMessage({
				jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'schemd_compile', arguments: args }
			})?.result).toMatchObject(error);
		}
	});

	it('advertises only the standards the installed compiler can draw', () => {
		const server = createSchemdMcpServer();
		const attrs = server.callTool('schemd_schema', { section: 'fence' }).structuredContent.data as { attributes: object };
		const supported = 'standard' in attrs.attributes;
		const source = 'resistor:R1 at (100, 100) #amber';
		for (const tool of server.tools) {
			const { fence } = tool.inputSchema.properties as { fence?: { properties: Record<string, unknown> } };
			if (!fence) continue;
			expect(fence.properties.standard).toEqual(supported ? { enum: ['ieee', 'iec'] } : undefined);
			if (!supported) {
				expect(server.callTool(tool.name, { source, fence: { standard: 'iec' }, edits: [] }))
					.toMatchObject({ isError: true, structuredContent: { error: expect.stringContaining('@schemd/core') } });
			}
		}
		for (const autoLayout of [false, true]) {
			const result = server.callTool('schemd_compile', { source, autoLayout, fence: { standard: 'iec' } });
			if (supported) expect(result.structuredContent.svg).toContain('symbol-resistor-iec');
			else expect(result.isError).toBe(true);
		}
	});

	it.each([[false, false], [true, false], [true, true]] as const)(
		'keeps discovery and JSON conversion aligned (core standard = %s, JSON standard = %s)',
		async (coreStandard, jsonStandard) => {
			vi.resetModules();
			const attributes = coreStandard ? { standard: { enum: ['ieee', 'iec'] } } : {};
			vi.doMock('@schemd/core/grammar', () => ({
				SCHEMATIC_LANGUAGE_DESCRIPTOR: { fence: { attributes } },
				buildSchemdJsonSchema: () => ({ properties: { fence: { properties: { title: {}, ...attributes } } } })
			}));
			vi.doMock('@schemd/json', () => ({
				validateSchemdJson: () => jsonStandard ? [] : [{ path: '/fence/standard' }],
				jsonToSchemd: () => ({ ok: true }),
				compileSchemdJson: () => ({ ok: true })
			}));
			try {
				const server = (await import('../src/index.js')).createSchemdMcpServer();
				const schema = server.callTool('schemd_schema', { section: 'json-schema' }).structuredContent.schema;
				const resource = server.handleMessage({
					jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'schemd://reference/schema.json' }
				})?.result as { contents: [{ text: string }] };
				expect(JSON.parse(resource.contents[0].text)).toEqual(schema);
				expect(schema).toHaveProperty('properties.fence.properties.title');
				expect(schema).toHaveProperty('properties.fence.properties', jsonStandard ? { title: {}, ...attributes } : { title: {} });
				const document = { fence: { standard: 'iec' }, components: [{ kind: 'resistor', id: 'R1' }] };
				for (const compile of [true, false]) {
					const result = server.callTool('schemd_from_json', { document, compile });
					expect(result.structuredContent.ok).toBe(jsonStandard);
					if (!jsonStandard) expect(result.structuredContent.error).toContain(coreStandard ? '@schemd/json' : '@schemd/core');
				}
				if (coreStandard) {
					const result = server.callTool('schemd_compile', { source: SAMPLE, fence: { standard: 'ieee' } });
					expect(result.structuredContent.ok).toBe(true);
				}
			} finally {
				vi.doUnmock('@schemd/core/grammar');
				vi.doUnmock('@schemd/json');
			}
		}
	);

	it('streams newline-delimited JSON-RPC over attachStdioTransport including split UTF-8 chunks', () => {
		const server = createSchemdMcpServer({ limits: { routingAttempts: 8 } });
		const input = new EventEmitter();
		const writes: string[] = [];
		attachStdioTransport(server, input, { write: (chunk) => writes.push(chunk) });

		const pingLine = JSON.stringify({ jsonrpc: '2.0', id: 'a', method: 'ping' });
		const notifLine = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' });
		const tailLine = JSON.stringify({ jsonrpc: '2.0', id: 'b', method: 'ping' });

		input.emit('data', new TextEncoder().encode(`${pingLine.slice(0, 10)}`));
		input.emit('data', `${pingLine.slice(10)}\n${notifLine}\n${tailLine}`);
		input.emit('end');

		expect(writes).toHaveLength(2);
		expect(JSON.parse(writes[0]!)).toEqual({ jsonrpc: '2.0', id: 'a', result: {} });
		expect(JSON.parse(writes[1]!)).toEqual({ jsonrpc: '2.0', id: 'b', result: {} });

		// Empty buffer on end writes nothing.
		const input2 = new EventEmitter();
		const writes2: string[] = [];
		attachStdioTransport(server, input2, { write: (chunk) => writes2.push(chunk) });
		input2.emit('end');
		expect(writes2).toEqual([]);
	});
});
