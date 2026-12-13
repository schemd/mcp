/** Smoke-test the actual tarball as an isolated JavaScript and TypeScript consumer. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const root = process.cwd();
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const scratch = mkdtempSync(join(tmpdir(), 'schemd-consumer-'));
const windows = process.platform === 'win32';
const npmCommand = windows ? process.execPath : 'npm';
const npmPrefix = windows ? [join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')] : [];

function npm(args, cwd) {
  return execFileSync(npmCommand, [...npmPrefix, ...args], { cwd, encoding: 'utf8' });
}

try {
  assert.ok(existsSync(join(root, 'dist/index.js')), 'Build the package before checking its tarball.');
  const [packed] = JSON.parse(npm(['pack', '--ignore-scripts', '--json', '--pack-destination', scratch], root));
  writeFileSync(join(scratch, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false',
    join(scratch, packed.filename), ...process.argv.slice(2)], scratch);

  const specifiers = Object.keys(manifest.exports).map((subpath) =>
    subpath === '.' ? manifest.name : manifest.name + subpath.slice(1));
  const imports = specifiers.map((specifier, index) =>
    `import * as entry${index} from ${JSON.stringify(specifier)};\nvoid entry${index};`).join('\n');
  writeFileSync(join(scratch, 'consumer.mts'), imports);

  let smoke = `import assert from 'node:assert/strict';\n${imports}\n`;
  smoke += `const server = entry0.createSchemdMcpServer();
  assert.equal(typeof server.handleMessage, "function");
  assert.equal(entry0.SERVER_INFO.version, '${manifest.version}');
  const fence = { standard: 'iec' };
  const source = 'resistor:R1 at (100, 100) #amber';
  const tools = server.tools.find(t => t.name === 'schemd_compile').inputSchema.properties;
  const schema = server.callTool('schemd_schema', { section: 'json-schema' }).structuredContent.schema;
  const document = { fence, components: [{ kind: 'resistor', id: 'R1', at: { x: 100, y: 100 } }] };
  const check = (response, advertised) => {
    if (advertised) assert.match(response.structuredContent.svg, /symbol-resistor-iec/);
    else assert.equal(response.isError, true);
  };
  check(server.callTool('schemd_compile', { source, fence, autoLayout: true }), tools.fence.properties.standard);
  check(server.callTool('schemd_from_json', { document }), schema.properties.fence.properties.standard);`;
  writeFileSync(join(scratch, 'consumer.mjs'), smoke);
  execFileSync(process.execPath, [join(scratch, 'consumer.mjs')], { cwd: scratch, stdio: 'inherit' });
  execFileSync('bun', [join(scratch, 'consumer.mjs')], { cwd: scratch, stdio: 'inherit' });
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--strict',
    '--noEmit', '--target', 'es2022', '--module', 'nodenext', '--moduleResolution', 'nodenext',
    join(scratch, 'consumer.mts')], { cwd: scratch, stdio: 'inherit' });
  const cli = join(scratch, 'node_modules', manifest.name, manifest.bin['schemd-mcp']);
  const response = execFileSync(process.execPath, [cli], {
    cwd: scratch, encoding: 'utf8', timeout: 10000,
    input: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'}) + '\n'
  });
  assert.equal(JSON.parse(response).result.tools.length, 10);
  console.log(`Verified ${specifiers.length} public entries from ${packed.filename} in Node, Bun, and TypeScript.`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
