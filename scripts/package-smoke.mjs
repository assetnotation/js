// The tarball npm would publish, installed where nothing else is, and used the
// way a consumer uses it: the public import, a validation against the schemas
// the package carries, and the command. The tests read `src`; this reads what
// ships, so a file left out of `files` or a broken `bin` fails here, before a
// number is burned.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const scratch = mkdtempSync(join(tmpdir(), 'asset-notation-smoke-'));
// Absolute paths only, nothing looked up on PATH: the npm that runs this script
// (`npm_execpath`), under the node that runs it.
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('run through npm: npm run package-smoke');
const npm = (args, cwd) =>
	execFileSync(process.execPath, [npmCli, ...args], {
		cwd,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'inherit']
	});

try {
	const [packed] = JSON.parse(npm(['pack', '--json', '--pack-destination', scratch], root));
	const consumer = join(scratch, 'consumer');
	mkdirSync(consumer);
	writeFileSync(
		join(consumer, 'package.json'),
		JSON.stringify({ name: 'consumer', private: true, type: 'module' })
	);
	npm(
		['install', '--ignore-scripts', '--no-audit', '--no-fund', join(scratch, packed.filename)],
		consumer
	);

	const example = join(consumer, 'minimal.json');
	writeFileSync(example, readFileSync(join(root, 'examples', 'minimal.json')));
	const probe = [
		"import { readFileSync } from 'node:fs';",
		"import { validate } from 'asset-notation';",
		`const result = validate(JSON.parse(readFileSync(${JSON.stringify(example)}, 'utf8')));`,
		'if (!result.valid) { console.error(JSON.stringify(result)); process.exit(1); }'
	].join('\n');
	execFileSync(process.execPath, ['--input-type=module', '-e', probe], {
		cwd: consumer,
		stdio: 'inherit'
	});
	execFileSync(join(consumer, 'node_modules', '.bin', 'asset-notation'), ['validate', example], {
		cwd: consumer,
		stdio: 'inherit'
	});
	console.log(`package smoke: ${packed.filename} imports, validates and runs`);
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
