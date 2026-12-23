/**
 * The tools an assistant calls, exercised as functions on a temporary file.
 * The transport is the SDK's business; what is protected here is each tool's
 * answer, the bytes it leaves on disk, and that an invalid document never
 * reaches the file.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	statSync,
	symlinkSync,
	writeFileSync,
	existsSync,
	lstatSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Refusal, annotationsOf, wealthTools, type Tool } from './mcp.js';
import { supportedVersions } from './validate.js';

const NOW = '2026-10-19T10:00:00.000Z';
const dir = mkdtempSync(join(tmpdir(), 'asset-notation-mcp-'));
let path: string;
let tools: Record<string, Tool>;
let n = 0;

function call(name: string, args: Record<string, unknown> = {}): unknown {
	return tools[name].run(args);
}

function refusal(name: string, args: Record<string, unknown> = {}): Refusal {
	try {
		call(name, args);
	} catch (error) {
		if (error instanceof Refusal) return error;
		throw error;
	}
	throw new Error(`${name} did not refuse`);
}

function stored(): Record<string, unknown> {
	return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

beforeEach(() => {
	path = join(dir, `wealth-${++n}.json`);
	tools = Object.fromEntries(wealthTools(path, () => NOW).map((t) => [t.name, t]));
});

describe('a write whose directory cannot be synced', () => {
	it('says the change was written, so it is not run twice', () => {
		const failing = Object.fromEntries(
			wealthTools(
				path,
				() => NOW,
				() => {
					throw Object.assign(new Error('io'), { code: 'EIO' });
				}
			).map((t) => [t.name, t])
		);
		let caught: unknown;
		try {
			failing.upsert_holding.run({ label: 'Current account', kind: 'checking', currency: 'EUR' });
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(Refusal);
		expect((caught as Refusal).message).toMatch(
			/WAS written .* \(EIO: io\).* Read the document before running the tool again/
		);
		expect((stored().holdings as unknown[]).length).toBe(1);
	});
});

describe('the MCP tools', () => {
	it('declare as destructive the tools that may replace what the file holds', () => {
		const destructive = Object.values(tools)
			.filter((tool) => annotationsOf(tool).destructiveHint)
			.map((tool) => tool.name);
		expect(destructive).toEqual(['upsert_holding', 'import_csv']);
		expect(annotationsOf(tools.add_valuation)).toEqual({
			readOnlyHint: false,
			destructiveHint: false,
			openWorldHint: false
		});
	});

	it('exposes the seven tools, with a description an assistant can act on', () => {
		expect(Object.keys(tools).sort()).toEqual([
			'add_valuation',
			'import_csv',
			'list_holdings',
			'net_worth',
			'read_document',
			'upsert_holding',
			'validate'
		]);
		for (const tool of Object.values(tools)) expect(tool.description.length).toBeGreaterThan(40);
	});

	it('never writes through a link planted at the old predictable temporary name', () => {
		const victim = join(dir, `victim-${n}.txt`);
		writeFileSync(victim, 'keep me');
		symlinkSync(victim, `${path}.${process.pid}.tmp`);
		call('upsert_holding', { label: 'Current account', kind: 'checking', currency: 'EUR' });
		expect(readFileSync(victim, 'utf8')).toBe('keep me');
		expect(
			readdirSync(dir).filter(
				(f) => f.startsWith(`wealth-${n}.json.`) && f !== `wealth-${n}.json.${process.pid}.tmp`
			)
		).toEqual([]);
	});

	it('writes a document reached through a link at its target, and keeps the link', () => {
		const target = join(dir, `target-${n}.json`);
		call('upsert_holding', { label: 'Current account', kind: 'checking', currency: 'EUR' });
		writeFileSync(target, readFileSync(path, 'utf8'));
		const linked = join(dir, `linked-${n}.json`);
		symlinkSync(target, linked);
		const through = Object.fromEntries(wealthTools(linked, () => NOW).map((t) => [t.name, t]));
		through.upsert_holding.run({ label: 'Savings', kind: 'savings', currency: 'EUR' });
		const held = JSON.parse(readFileSync(target, 'utf8')) as { holdings: unknown[] };
		expect(held.holdings).toHaveLength(2);
		expect(lstatSync(linked).isSymbolicLink()).toBe(true);
	});

	it('upsert_holding creates a minimal valid document of the newest version', () => {
		expect(existsSync(path)).toBe(false);
		const holding = call('upsert_holding', {
			label: 'Current account',
			kind: 'checking',
			currency: 'EUR'
		});
		expect(holding).toEqual({
			id: 'h1',
			kind: 'checking',
			nature: 'asset',
			label: 'Current account',
			currency: 'EUR'
		});
		const doc = stored();
		expect(doc.assetnotation).toBe(supportedVersions().at(-1));
		expect(doc.generatedAt).toBe(NOW);
		expect(Object.keys(doc)).toEqual(['assetnotation', 'generatedAt', 'generator', 'holdings']);
		expect(call('validate')).toMatchObject({ valid: true });
	});

	it('writes the file whole, two-space indented, and the same bytes twice', () => {
		call('upsert_holding', { id: 'h1', label: 'A' });
		const first = readFileSync(path, 'utf8');
		expect(first.endsWith('}\n')).toBe(true);
		expect(first).toContain('\n  "holdings": [\n    {\n      "id": "h1"');
		call('upsert_holding', { id: 'h1', label: 'A' });
		expect(readFileSync(path, 'utf8')).toBe(first);
	});

	it('upsert_holding updates the fields given and keeps the rest', () => {
		call('upsert_holding', {
			id: 'flat',
			label: '12 Main St',
			kind: 'real_estate',
			currency: 'EUR'
		});
		const updated = call('upsert_holding', {
			id: 'flat',
			label: 'Flat, 12 Main St',
			institution: 'Example Bank'
		});
		expect(updated).toMatchObject({
			id: 'flat',
			kind: 'real_estate',
			currency: 'EUR',
			label: 'Flat, 12 Main St',
			institutionId: 'i1'
		});
		expect(stored().institutions).toEqual([{ id: 'i1', name: 'Example Bank' }]);
		expect(stored().holdings).toHaveLength(1);
		call('upsert_holding', {
			id: 'loan',
			nature: 'liability',
			kind: 'mortgage',
			institution: 'Example Bank'
		});
		expect(stored().institutions).toHaveLength(1);
	});

	it('upsert_holding removes a relation given as null', () => {
		call('upsert_holding', { id: 'account', label: 'Account', institution: 'Example Bank' });
		call('upsert_holding', { id: 'position', label: 'Fund', parentId: 'account' });
		const unlinked = call('upsert_holding', { id: 'position', parentId: null });
		expect(unlinked).not.toHaveProperty('parentId');
		const free = call('upsert_holding', { id: 'account', institution: null });
		expect(free).not.toHaveProperty('institutionId');
		expect(free).toMatchObject({ label: 'Account' });
	});

	it('mints the next id past an imported one beyond 2^53', () => {
		call('upsert_holding', { id: 'h9007199254740992', label: 'Imported' });
		const next = call('upsert_holding', { label: 'New' });
		expect(next).toMatchObject({ id: 'h9007199254740993' });
	});

	it('refuses a write that would make the document invalid, and leaves the file as it was', () => {
		call('upsert_holding', { id: 'h1', label: 'A' });
		const before = readFileSync(path, 'utf8');
		const error = refusal('upsert_holding', { id: 'h2', currency: 'euros' });
		expect(error.message).toMatch(/invalid; nothing was written/);
		expect(error.details.join('\n')).toMatch(/\/holdings\/1\/currency must match pattern/);
		expect(readFileSync(path, 'utf8')).toBe(before);
	});

	it('add_valuation appends to the history and amounts stay strings', () => {
		call('upsert_holding', { id: 'h1', label: 'Savings', currency: 'EUR' });
		const v = call('add_valuation', {
			holdingId: 'h1',
			asOf: '2026-09-30',
			amount: '1000.00',
			currency: 'EUR'
		});
		expect(v).toEqual({
			id: 'v1',
			holdingId: 'h1',
			asOf: '2026-09-30',
			value: { amount: '1000.00', currency: 'EUR' }
		});
		call('add_valuation', {
			holdingId: 'h1',
			asOf: '2026-10-18',
			amount: '1010.25',
			currency: 'EUR',
			source: 'statement'
		});
		expect(stored().valuations).toHaveLength(2);
		expect(readFileSync(path, 'utf8')).toContain('"amount": "1010.25"');
	});

	it('add_valuation refuses a holding that is not there and a file that is not there', () => {
		expect(
			refusal('add_valuation', {
				holdingId: 'h9',
				asOf: '2026-01-01',
				amount: '1',
				currency: 'EUR'
			}).message
		).toMatch(/does not exist yet/);
		call('upsert_holding', { id: 'h1' });
		const before = readFileSync(path, 'utf8');
		// The validator keeps an unresolved reference as a note, for partial
		// documents; recorded here, the sum would vanish from every total.
		expect(
			refusal('add_valuation', {
				holdingId: 'h9',
				asOf: '2026-01-01',
				amount: '1',
				currency: 'EUR'
			}).message
		).toMatch(/no holding has the id "h9"/);
		expect(readFileSync(path, 'utf8')).toBe(before);
	});

	it('add_valuation refuses a debt valued below zero', () => {
		call('upsert_holding', { id: 'h1', nature: 'liability', label: 'Prêt' });
		expect(
			refusal('add_valuation', {
				holdingId: 'h1',
				asOf: '2026-01-01',
				amount: '-90000',
				currency: 'EUR'
			}).message
		).toMatch(/zero or more/);
		expect(stored().valuations ?? []).toEqual([]);
	});

	it('a save keeps the file private: owner-only when new, the same mode when replaced', () => {
		call('upsert_holding', { id: 'h1', label: 'Livret' });
		expect(statSync(path).mode & 0o777).toBe(0o600);
		chmodSync(path, 0o640);
		call('upsert_holding', { id: 'h1', label: 'Livret A' });
		expect(statSync(path).mode & 0o777).toBe(0o640);
	});

	it('net_worth sums the latest valuation of each holding, exactly, per currency', () => {
		call('upsert_holding', { id: 'cash', kind: 'checking', currency: 'EUR' });
		call('upsert_holding', { id: 'flat', kind: 'real_estate', currency: 'EUR' });
		call('upsert_holding', { id: 'loan', kind: 'mortgage', nature: 'liability', currency: 'EUR' });
		call('upsert_holding', { id: 'usd', kind: 'brokerage', currency: 'USD' });
		call('upsert_holding', { id: 'empty', kind: 'other' });
		call('add_valuation', {
			holdingId: 'cash',
			asOf: '2026-09-01',
			amount: '100.10',
			currency: 'EUR'
		});
		call('add_valuation', {
			holdingId: 'cash',
			asOf: '2026-10-01',
			amount: '0.20',
			currency: 'EUR'
		});
		call('add_valuation', {
			holdingId: 'flat',
			asOf: '2026-06-01',
			amount: '300000',
			currency: 'EUR'
		});
		call('add_valuation', {
			holdingId: 'loan',
			asOf: '2026-10-01',
			amount: '176400.00',
			currency: 'EUR'
		});
		call('add_valuation', {
			holdingId: 'usd',
			asOf: '2026-10-01',
			amount: '1234.5',
			currency: 'USD'
		});
		expect(call('net_worth')).toEqual({
			asOf: expect.any(String),
			byCurrency: [
				{ currency: 'EUR', assets: '300000.20', liabilities: '176400.00', net: '123600.20' },
				{ currency: 'USD', assets: '1234.5', liabilities: '0', net: '1234.5' }
			],
			oldestAsOf: '2026-06-01',
			unvaluedHoldingIds: ['empty'],
			valuedHoldings: 4,
			uncountedContainerIds: [],
			absentHoldingIds: []
		});
	});

	it('list_holdings names the institution and the latest valuation', () => {
		call('upsert_holding', {
			id: 'h1',
			label: 'Savings',
			institution: 'Example Bank',
			currency: 'EUR'
		});
		call('add_valuation', {
			holdingId: 'h1',
			asOf: '2026-10-01',
			amount: '10',
			currency: 'EUR',
			source: 'statement'
		});
		expect(call('list_holdings')).toEqual([
			{
				id: 'h1',
				kind: 'other',
				nature: 'asset',
				label: 'Savings',
				currency: 'EUR',
				institutionId: 'i1',
				institution: 'Example Bank',
				latestValuation: {
					asOf: '2026-10-01',
					value: { amount: '10', currency: 'EUR' },
					source: 'statement'
				}
			}
		]);
	});

	it('read_document returns the file and refuses one that is not JSON', () => {
		call('upsert_holding', { id: 'h1' });
		expect(call('read_document')).toEqual(stored());
		writeFileSync(path, '{broken');
		expect(refusal('read_document').message).toMatch(/is not JSON/);
	});

	it('import_csv creates the file, merges by id or label, and never overwrites a stranger by coincidence', () => {
		const first = call('import_csv', {
			csv: 'label;amount;asOf;institution\nLivret;1 234,56;30/09/2026;Example Bank\n'
		});
		expect(first).toEqual({ holdingIds: ['h1'], valuations: 1 });
		expect(stored().holdings).toEqual([
			{
				id: 'h1',
				kind: 'other',
				nature: 'asset',
				currency: 'EUR',
				label: 'Livret',
				institutionId: 'i1'
			}
		]);

		call('upsert_holding', { id: 'h2', label: 'Flat', kind: 'real_estate' });
		// Rows: one matches h1 by label, one matches Flat by label, one is a stranger whose minted id h1 is taken.
		const second = call('import_csv', {
			csv: 'label,amount,asOf\nLivret,1300,2026-10-18\nFlat,300000,2026-10-18\nNew car,9000,2026-10-18\n'
		});
		expect(second).toEqual({ holdingIds: ['h1', 'h2', 'h3'], valuations: 3 });
		const holdings = stored().holdings as { id: string; label: string }[];
		expect(holdings.map((h) => [h.id, h.label])).toEqual([
			['h1', 'Livret'],
			['h2', 'Flat'],
			['h3', 'New car']
		]);
		expect(stored().valuations).toHaveLength(4);
		expect(call('net_worth')).toMatchObject({
			byCurrency: [{ currency: 'EUR', assets: '310300', liabilities: '0', net: '310300' }]
		});
	});

	it('import_csv keeps what the sheet does not say: a debt re-imported with label and amount stays a debt', () => {
		call('upsert_holding', {
			id: 'h1',
			label: 'Loan',
			kind: 'loan',
			nature: 'liability',
			currency: 'USD'
		});
		call('import_csv', { csv: 'label;amount;asOf\nLoan;90 000;2026-10-18\n' });
		expect(stored().holdings).toEqual([
			{ id: 'h1', kind: 'loan', nature: 'liability', currency: 'USD', label: 'Loan' }
		]);
		// The amount is the loan's, so it is in the loan's currency, not the converter's EUR.
		expect(stored().valuations).toEqual([
			{ id: 'v1', holdingId: 'h1', asOf: '2026-10-18', value: { amount: '90000', currency: 'USD' } }
		]);
	});

	it('import_csv keeps a currency the row states, by column or by sign', () => {
		call('upsert_holding', { id: 'h1', label: 'Broker', currency: 'USD' });
		call('import_csv', { csv: 'label;amount;asOf\nBroker;100 \u20AC;2026-10-18\n' });
		call('import_csv', { csv: 'label;amount;asOf;currency\nBroker;200;2026-10-19;GBP\n' });
		const values = (stored().valuations as { value: { currency: string } }[]).map(
			(v) => v.value.currency
		);
		expect(values).toEqual(['EUR', 'GBP']);
	});

	it('import_csv refuses one id given to two holdings, and a row it could only guess', () => {
		expect(
			refusal('import_csv', { csv: 'id;label;amount\na1;Livret;100\na1;PEA;200\n' }).message
		).toBe('the CSV gives the id "a1" to two different holdings');
		call('upsert_holding', { id: 'a1', label: 'Livret' });
		call('upsert_holding', { id: 'a2', label: 'PEA' });
		expect(refusal('import_csv', { csv: 'id;label;amount\na2;Livret;100\n' }).message).toBe(
			'the CSV row with id "a2" names another holding than "PEA"'
		);
		call('upsert_holding', { id: 'a3', label: 'Livret' });
		expect(refusal('import_csv', { csv: 'label;amount\nLivret;100\n' }).message).toBe(
			'2 holdings are labelled "Livret"; give the row an id or an institution'
		);
		// A history, one row per date under one id, is one holding.
		call('import_csv', {
			csv: 'id;label;amount;asOf\na2;PEA;100;2026-09-30\na2;PEA;110;2026-10-18\n'
		});
		expect((stored().valuations as unknown[]).length).toBe(2);
	});

	it('import_csv matches a label only within the same institution', () => {
		call('import_csv', { csv: 'label;amount;asOf;institution\nSavings;100;2026-10-01;Bank A\n' });
		call('import_csv', { csv: 'label;amount;asOf;institution\nSavings;200;2026-10-01;Bank B\n' });
		const holdings = stored().holdings as { id: string; institutionId: string }[];
		expect(holdings.map((h) => [h.id, h.institutionId])).toEqual([
			['h1', 'i1'],
			['h2', 'i2']
		]);
		expect(call('net_worth')).toMatchObject({ byCurrency: [{ assets: '300' }] });
	});

	it('a write refuses to erase what another writer saved since the read, and leaves no stray file', () => {
		call('upsert_holding', { id: 'h1', label: 'Livret' });
		let theirs = '';
		const racing = Object.fromEntries(
			wealthTools(path, () => {
				// Runs inside the write, after this call read the file.
				const doc = stored();
				(doc.holdings as { label: string }[])[0].label = 'Livret A';
				theirs = `${JSON.stringify(doc, null, 2)}\n`;
				writeFileSync(path, theirs);
				return NOW;
			}).map((t) => [t.name, t])
		);
		expect(() => racing.upsert_holding.run({ id: 'h2', label: 'PEA' })).toThrow(
			/changed since it was read/
		);
		expect(readFileSync(path, 'utf8')).toBe(theirs);
		expect(readdirSync(dir).filter((f) => f.startsWith(`wealth-${n}.json.`))).toEqual([]);
		call('upsert_holding', { id: 'h2', label: 'PEA' });
		expect((stored().holdings as unknown[]).length).toBe(2);
	});

	it('a document that does not validate is neither totalled nor changed', () => {
		call('upsert_holding', { id: 'h1', label: 'Livret' });
		const broken = { ...stored(), holdings: 'not a list' };
		writeFileSync(path, JSON.stringify(broken));
		const before = readFileSync(path, 'utf8');
		for (const [name, args] of [
			['net_worth', {}],
			['list_holdings', {}],
			['upsert_holding', { id: 'h2', label: 'PEA' }],
			['add_valuation', { holdingId: 'h1', asOf: '2026-10-18', amount: '1', currency: 'EUR' }],
			['import_csv', { csv: 'label;amount\nPEA;1\n' }]
		] as const)
			expect(refusal(name, args).message).toMatch(/is not a valid document/);
		expect(readFileSync(path, 'utf8')).toBe(before);
	});

	it('a write leaves only the document in its folder', () => {
		call('upsert_holding', { id: 'h1', label: 'Livret' });
		const name = path.split(/[\\/]/).pop() as string;
		expect(readdirSync(dir).filter((f) => f.startsWith(name))).toEqual([name]);
	});

	it('import_csv refuses a spreadsheet it cannot read, in one line', () => {
		expect(refusal('import_csv', { csv: 'a;b\n' }).message).toBe(
			'the CSV has neither a label nor an amount column'
		);
		expect(existsSync(path)).toBe(false);
	});
});
