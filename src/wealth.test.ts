import { describe, it, expect } from 'vitest';
import { toCsv } from './csv.js';
import { listHoldings, mergeCsv, netWorth, normalize, upsertHolding } from './wealth.js';

type AssetNotationDocument = Parameters<typeof upsertHolding>[0];

/* Audit Codex 2026-11-11: an update that named one attribute replaced the
 * whole object, so changing a rate dropped the end date of the loan. */
describe('upsertHolding keeps what it was not told to change', () => {
	const loan = (): AssetNotationDocument =>
		({
			holdings: [
				{
					id: 'h1',
					kind: 'loan',
					nature: 'liability',
					attributes: { rate: '3', endDate: '2040-01-01' }
				}
			]
		}) as unknown as AssetNotationDocument;

	it('changes one attribute and keeps the others', () => {
		const { holding } = upsertHolding(loan(), { id: 'h1', attributes: { rate: '4' } });
		expect(holding.attributes).toEqual({ rate: '4', endDate: '2040-01-01' });
	});

	it('removes an attribute set to null, and all of them on attributes: null', () => {
		const one = upsertHolding(loan(), { id: 'h1', attributes: { endDate: null } });
		expect(one.holding.attributes).toEqual({ rate: '3' });
		const all = upsertHolding(loan(), { id: 'h1', attributes: null });
		expect(all.holding).not.toHaveProperty('attributes');
		const emptied = upsertHolding(loan(), { id: 'h1', attributes: { rate: null, endDate: null } });
		expect(emptied.holding).not.toHaveProperty('attributes');
	});

	it('leaves attributes alone when the input does not name them', () => {
		const { holding } = upsertHolding(loan(), { id: 'h1', label: 'Prêt immo' });
		expect(holding.attributes).toEqual({ rate: '3', endDate: '2040-01-01' });
	});

	it('gives a new holding the attributes it is created with', () => {
		const { holding } = upsertHolding({ holdings: [] } as unknown as AssetNotationDocument, {
			label: 'Livret',
			attributes: { rate: '2.4', ceiling: null }
		});
		expect(holding.attributes).toEqual({ rate: '2.4' });
	});
});

describe('ids already in use', () => {
	it('never mints an id a valuation already points at', () => {
		const partial = {
			valuations: [
				{ id: 'v1', holdingId: 'h1', asOf: '2026-01-01', value: { amount: '500', currency: 'EUR' } }
			]
		} as unknown as AssetNotationDocument;
		const { holding } = upsertHolding(partial, { label: 'Livret' });
		expect(holding.id).not.toBe('h1');
	});

	it('keeps two holdings the sheet named apart, under the same label', () => {
		const { doc } = mergeCsv({}, 'id;label;amount\ncompte-a;Réserve;100\ncompte-b;Réserve;200\n', {
			baseCurrency: 'EUR'
		});
		const holdings = (doc.holdings ?? []) as { id: string }[];
		expect(holdings.map((h) => h.id).sort()).toEqual(['compte-a', 'compte-b']);
		const valuations = (doc.valuations ?? []) as { holdingId: string; value: { amount: string } }[];
		expect(valuations.map((v) => [v.holdingId, v.value.amount])).toEqual([
			['compte-a', '100'],
			['compte-b', '200']
		]);
	});
});

describe('netWorth on a large portfolio', () => {
	it('adds 20 000 accounts in one currency without copying the list each time', () => {
		const n = 20_000;
		const holdings = Array.from({ length: n }, (_, i) => ({
			id: `h${i}`,
			kind: 'other',
			nature: 'asset'
		}));
		const valuations = holdings.map((h, i) => ({
			id: `v${i}`,
			holdingId: h.id,
			asOf: '2026-01-01',
			value: { amount: '1', currency: 'EUR' }
		}));
		const doc = { holdings, valuations } as unknown as AssetNotationDocument;
		const started = performance.now();
		const net = netWorth(doc);
		// Measured on 2026-11-13: 41 ms in place, 1 202 ms when each holding copied the list.
		expect(performance.now() - started).toBeLessThan(500);
		expect(net.byCurrency[0].net).toMatch(/^20000(\.0+)?$/);
	});
});

/* Audit Codex 2026-11-17, angle 2. */
describe('own keys survive a save', () => {
	it('keeps a document key named like an inherited property', () => {
		const doc = JSON.parse(
			'{"assetnotation":"0.5.0","constructor":"mine","toString":"x"}'
		) as AssetNotationDocument;
		const saved = normalize(doc, '2026-12-01T00:00:00Z');
		expect(Object.hasOwn(saved, 'constructor')).toBe(true);
		expect(JSON.parse(JSON.stringify(saved))).toMatchObject({ constructor: 'mine', toString: 'x' });
	});

	it('keeps an attribute named __proto__ as a property, not a prototype', () => {
		const doc = {
			holdings: [{ id: 'h1', kind: 'loan', nature: 'liability' }]
		} as unknown as AssetNotationDocument;
		const attributes = JSON.parse('{"__proto__":{"x":1},"rate":"3"}') as Record<string, unknown>;
		const { holding } = upsertHolding(doc, { id: 'h1', attributes });
		expect(Object.hasOwn(holding.attributes as object, '__proto__')).toBe(true);
		expect(JSON.stringify(holding.attributes)).toBe('{"__proto__":{"x":1},"rate":"3"}');
	});
});

describe('netWorth says which container valuations it left out', () => {
	it('lists an account valued on its own whose position has no valuation', () => {
		const doc = {
			holdings: [
				{ id: 'h1', kind: 'securities-account', nature: 'asset', currency: 'EUR' },
				{ id: 'h2', kind: 'equity', nature: 'asset', parentId: 'h1', currency: 'EUR' }
			],
			valuations: [
				{
					id: 'v1',
					holdingId: 'h1',
					asOf: '2026-11-30',
					value: { amount: '100000', currency: 'EUR' }
				}
			]
		} as unknown as AssetNotationDocument;
		const n = netWorth(doc);
		expect(n.unvaluedHoldingIds).toEqual(['h2']);
		expect(n.uncountedContainerIds).toEqual(['h1']);
	});
});

describe('netWorth is true at a date', () => {
	const doc = (valuations: [string, string, string][], holdings: object[]): AssetNotationDocument =>
		({
			holdings,
			valuations: valuations.map(([holdingId, asOf, amount], i) => ({
				id: `v${i}`,
				holdingId,
				asOf,
				value: { amount, currency: 'EUR' }
			}))
		}) as unknown as AssetNotationDocument;
	const loan = { id: 'loan', kind: 'loan', nature: 'liability' };
	const cash = { id: 'cash', kind: 'checking', nature: 'asset' };

	it('owes a loan what is owed today, not what its schedule ends on', () => {
		const scheduled = doc(
			[
				['loan', '2026-01-01', '100000'],
				['loan', '2099-01-01', '0']
			],
			[loan]
		);
		expect(netWorth(scheduled).byCurrency[0].liabilities).toBe('100000');
		expect(netWorth(scheduled, { asOf: '2099-01-01' }).byCurrency[0].liabilities).toBe('0');
		expect(listHoldings(scheduled)[0].latestValuation).toMatchObject({ asOf: '2026-01-01' });
		expect(toCsv(scheduled)).toContain(';100000;2026-01-01;');
		expect(toCsv(scheduled, { asOf: '2099-01-02' })).toContain(';0;2099-01-01;');
	});

	it('leaves out a holding closed or not opened yet, and says which', () => {
		const dated = doc(
			[
				['gone', '2020-01-01', '50'],
				['later', '2020-01-01', '70'],
				['cash', '2020-01-01', '10']
			],
			[
				{ ...cash, id: 'gone', closedAt: '2026-06-01' },
				{ ...cash, id: 'later', openedAt: '2026-07-01' },
				{ ...cash, openedAt: '2020-01-01', closedAt: '2099-01-01' }
			]
		);
		const total = netWorth(dated, { asOf: '2026-06-01' });
		expect(total.byCurrency[0].net).toBe('10');
		expect(total.absentHoldingIds).toEqual(['gone', 'later']);
		expect(netWorth(dated, { asOf: '2026-05-31' }).byCurrency[0].net).toBe('60');
	});

	it('counts a balance dated today where today came first, and one of the whole asked day', () => {
		const today = doc([['cash', '2026-12-24', '10']], [cash]);
		expect(netWorth(today, { asOf: '2026-12-23T15:00:00Z' }).valuedHoldings).toBe(1);
		expect(netWorth(today, { asOf: '2026-12-23T09:00:00Z' }).unvaluedHoldingIds).toEqual(['cash']);
		const evening = doc([['cash', '2026-12-24T20:00:00Z', '10']], [cash]);
		expect(netWorth(evening, { asOf: '2026-12-24' }).valuedHoldings).toBe(1);
	});

	it.each(['2016-12-31T23:59:60Z', '2016-12-31T20:00:00+02'])(
		'reads %s as newer than 2015',
		(asOf) => {
			const dated = doc(
				[
					['cash', '2015-01-01', '100'],
					['cash', asOf, '200']
				],
				[cash]
			);
			expect(netWorth(dated).byCurrency[0].net).toBe('200');
		}
	);
});

describe('mergeCsv and the dollar', () => {
	it('reads a dollar sign in the dollar of the document', () => {
		const { doc } = mergeCsv(
			{ baseCurrency: 'CAD', holdings: [] } as unknown as AssetNotationDocument,
			'label,amount\nCash,$100',
			{}
		);
		expect((doc.holdings as { currency: string }[])[0].currency).toBe('CAD');
	});
});
