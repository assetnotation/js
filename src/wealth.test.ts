import { describe, it, expect } from 'vitest';
import { mergeCsv, netWorth, normalize, upsertHolding } from './wealth.js';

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
