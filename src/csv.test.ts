/**
 * The spreadsheet bridge. Most of this file is about the two things that decide
 * whether someone outside an English-speaking office can use the format at all:
 * a semicolon separating columns, and a comma inside a number.
 */

import { describe, it, expect } from 'vitest';
import { fromCsv, toCsv } from './csv.js';
import { mergeCsv, netWorth } from './wealth.js';
import { validate, supportedVersions } from './validate.js';

const STAMP = '2026-08-01T00:00:00Z';

describe('reading a spreadsheet as people actually save it', () => {
	it('reads a French export: semicolons between columns, commas inside numbers', () => {
		// The failure this prevents is silent and total: read as comma-separated,
		// "4210,55" becomes two columns and every balance is destroyed.
		const doc = fromCsv(
			'label;kind;nature;currency;institution;amount;asOf\n' +
				'Compte courant;checking;asset;EUR;Crédit Mutuel;4210,55;2026-06-24\n',
			{ generatedAt: STAMP }
		);

		expect(doc.holdings).toHaveLength(1);
		const v = (doc.valuations as Record<string, unknown>[])[0];
		expect((v.value as Record<string, unknown>).amount).toBe('4210.55');
		expect((doc.institutions as Record<string, unknown>[])[0].name).toBe('Crédit Mutuel');
	});

	it('reads an English export: commas between columns, dots inside numbers', () => {
		const doc = fromCsv('label,nature,currency,amount\nSavings,asset,USD,1200.40\n', {
			generatedAt: STAMP
		});
		const v = (doc.valuations as Record<string, unknown>[])[0];
		expect((v.value as Record<string, unknown>).amount).toBe('1200.40');
	});

	it('drops thousands grouping without touching the decimal mark', () => {
		const dot = fromCsv('label,amount\nA,"1,234.56"\n', { generatedAt: STAMP });
		expect(
			((dot.valuations as Record<string, unknown>[])[0].value as Record<string, unknown>).amount
		).toBe('1234.56');

		// The narrow no-break space French spreadsheets use for thousands.
		const fr = fromCsv('label;amount\nA;1 234,56\n', { generatedAt: STAMP });
		expect(
			((fr.valuations as Record<string, unknown>[])[0].value as Record<string, unknown>).amount
		).toBe('1234.56');

		// The other half of the same habit, and the one that costs: a German or
		// Spanish sheet groups thousands with a DOT. Read as the English shape it
		// gives "1.23456", a balance a thousand times too small, and nothing
		// fails. Position decides: the rightmost mark is the decimal one.
		const de = fromCsv('label;amount\nA;1.234,56\n', { generatedAt: STAMP });
		expect(
			((de.valuations as Record<string, unknown>[])[0].value as Record<string, unknown>).amount
		).toBe('1234.56');

		// More than one group, both ways round.
		const millions = fromCsv('label;amount\nA;1.234.567,89\nB;"2,345,678.90"\n', {
			generatedAt: STAMP
		});
		expect(
			(millions.valuations as Record<string, unknown>[]).map(
				(v) => (v.value as Record<string, unknown>).amount
			)
		).toEqual(['1234567.89', '2345678.90']);
	});

	it('keeps a misplaced thousands mark as written, for validate to refuse', () => {
		const typo = fromCsv('label;amount\nReserve;1,23.45\nB;"1.2345,67"\n', { generatedAt: STAMP });
		expect(
			(typo.valuations as Record<string, unknown>[]).map(
				(v) => (v.value as Record<string, unknown>).amount
			)
		).toEqual(['1,23.45', '1.2345,67']);
		expect(validate(typo).valid).toBe(false);
	});

	it('reads an amount saved in a currency format, sign and all', () => {
		// "12 345,67 EUR-sign" is what a cell formatted as currency exports. The
		// sign used to stay glued to the number and the document was invalid.
		const doc = fromCsv(
			'label;currency;amount\n' +
				'Livret;;12 345,67 \u20AC\n' +
				'Brokerage;;$1,234.50\n' +
				'Savings;GBP;\u00A3 980,00\n' +
				'Loan;;EUR -1 000\n',
			{ generatedAt: STAMP }
		);
		const values = (doc.valuations as Record<string, unknown>[]).map(
			(v) => v.value as Record<string, unknown>
		);
		expect(values.map((v) => v.amount)).toEqual(['12345.67', '1234.50', '980.00', '-1000']);
		expect(values.map((v) => v.currency)).toEqual(['EUR', 'USD', 'GBP', 'EUR']);
		expect(validate(doc).valid).toBe(true);
	});

	it('takes the currency from the sign over a document default, never over the column', () => {
		const signed = fromCsv('label;amount\nBrokerage;$12\n', {
			generatedAt: STAMP,
			baseCurrency: 'EUR'
		});
		const v = (signed.valuations as Record<string, unknown>[])[0].value as Record<string, unknown>;
		expect(v).toEqual({ amount: '12', currency: 'USD' });

		// A sign that contradicts its own row is not resolved by guessing: the raw
		// text stays, and validation says so, instead of a balance changing currency.
		const contradicted = fromCsv('label;currency;amount\nBrokerage;USD;12 \u20AC\n', {
			generatedAt: STAMP
		});
		expect(validate(contradicted).valid).toBe(false);
	});

	it('reads a slashed date in the order the caller states, whatever the delimiter', () => {
		// 2026-11-12 (Codex audit): a French date in a comma-separated file read month first.
		const asOf = (doc: ReturnType<typeof fromCsv>) =>
			(doc.valuations as Record<string, unknown>[]).map((v) => v.asOf);
		const csv = 'label,amount,asOf\nA,1,03/06/2026\nB,2,24/06/2026\n';
		expect(asOf(fromCsv(csv, { generatedAt: STAMP }))).toEqual(['2026-03-06', '2026-06-24']);
		expect(asOf(fromCsv(csv, { generatedAt: STAMP, dateOrder: 'day-first' }))).toEqual([
			'2026-06-03',
			'2026-06-24'
		]);
		const monthFirst = fromCsv('label;amount;asOf\nA;1;03/06/2026\nB;2;24/06/2026\n', {
			generatedAt: STAMP,
			dateOrder: 'month-first'
		});
		expect(asOf(monthFirst)).toEqual(['2026-03-06', '24/06/2026']);
		expect(validate(monthFirst).valid).toBe(false);
	});

	it('reads the dates a spreadsheet writes, day first where the columns say so', () => {
		// A French or German sheet dates a row "24/06/2026" or "24.06.2026", and
		// the row used to reach the document as written, where the schema
		// refuses it. When both readings fit, the delimiter decides, as for an
		// amount: a semicolon comes from a sheet that writes the day first.
		const european = fromCsv(
			'label;amount;asOf\nA;1;24/06/2026\nB;2;24.06.2026\nC;3;3/6/2026\nD;4;2026-06-24\n',
			{ generatedAt: STAMP }
		);
		expect((european.valuations as Record<string, unknown>[]).map((v) => v.asOf)).toEqual([
			'2026-06-24',
			'2026-06-24',
			'2026-06-03',
			'2026-06-24'
		]);
		expect(validate(european).valid).toBe(true);

		const american = fromCsv('label,amount,asOf\nA,1,06/24/2026\nB,2,3/6/2026\nC,3,24/06/2026\n', {
			generatedAt: STAMP
		});
		expect((american.valuations as Record<string, unknown>[]).map((v) => v.asOf)).toEqual([
			'2026-06-24',
			'2026-03-06',
			'2026-06-24'
		]);

		// A date in no shape this reads is kept as written, for validate to refuse.
		const odd = fromCsv('label;amount;asOf\nA;1;June 2026\n', { generatedAt: STAMP });
		expect((odd.valuations as Record<string, unknown>[])[0].asOf).toBe('June 2026');
		expect(validate(odd).valid).toBe(false);
	});

	it('reads a currency column that holds a sign rather than a code', () => {
		const doc = fromCsv('label;currency;amount\nA;\u20AC;10\nB;usd;20\n', { generatedAt: STAMP });
		expect((doc.holdings as Record<string, unknown>[]).map((h) => h.currency)).toEqual([
			'EUR',
			'USD'
		]);
		expect(validate(doc).valid).toBe(true);
	});

	it('declares the newest version this build validates', () => {
		const doc = fromCsv('label;amount\nA;1\n', { generatedAt: STAMP });
		expect(doc.assetnotation).toBe(supportedVersions().at(-1));
	});

	it('keeps an amount as a string, so no float rounds a balance', () => {
		const doc = fromCsv('label;amount\nA;0,10\nB;0,20\n', { generatedAt: STAMP });
		const amounts = (doc.valuations as Record<string, unknown>[]).map(
			(v) => (v.value as Record<string, unknown>).amount
		);
		expect(amounts).toEqual(['0.10', '0.20']);
	});

	it('honours quotes, so a label may contain the delimiter', () => {
		const doc = fromCsv('label;amount\n"Livret A; ancien";100\n', { generatedAt: STAMP });
		expect((doc.holdings as Record<string, unknown>[])[0].label).toBe('Livret A; ancien');
	});

	it('treats an unstated nature as an asset, never as a debt', () => {
		// A spreadsheet of balances is a list of assets. Guessing "liability"
		// would flip the sign of someone's net worth.
		const doc = fromCsv('label;amount\nA;100\n', { generatedAt: STAMP });
		expect((doc.holdings as Record<string, unknown>[])[0].nature).toBe('asset');
	});

	it('names one institution once, however many rows mention it', () => {
		const doc = fromCsv(
			'label;institution;amount\nA;Boursorama;1\nB;Boursorama;2\nC;Fortuneo;3\n',
			{ generatedAt: STAMP }
		);
		expect(doc.institutions).toHaveLength(2);
		const holdings = doc.holdings as Record<string, unknown>[];
		expect(holdings[0].institutionId).toBe(holdings[1].institutionId);
		expect(holdings[2].institutionId).not.toBe(holdings[0].institutionId);
	});

	it('skips the blank rows every real export ends with', () => {
		const doc = fromCsv('label;amount\nA;1\n;\n\n', { generatedAt: STAMP });
		expect(doc.holdings).toHaveLength(1);
	});

	it('keeps an identified holding with neither a label nor a valuation across a round trip', () => {
		const source = fromCsv('id;label;kind;institution;amount\nacc-7;;checking;Banque;\n', {
			generatedAt: STAMP
		});
		const back = fromCsv(toCsv(source), { generatedAt: STAMP });
		const holdings = back.holdings as Record<string, unknown>[];
		expect(holdings).toHaveLength(1);
		expect(holdings[0].id).toBe('acc-7');
		expect(holdings[0].label).toBeUndefined();
		expect(back.valuations).toBeUndefined();
		expect(back.institutions).toEqual([{ id: 'i1', name: 'Banque' }]);
	});

	it('produces a document this library itself accepts', () => {
		// The bar that matters: converting must not hand back something the
		// validator rejects, or the fault surfaces later and somewhere else.
		const doc = fromCsv(
			'label;kind;nature;currency;institution;amount;asOf\n' +
				'Compte;checking;asset;EUR;Banque;10,00;2026-06-24\n' +
				'Prêt;mortgage;liability;EUR;Banque;90000,00;2026-06-24\n',
			{ generatedAt: STAMP, baseCurrency: 'EUR' }
		);
		const result = validate(doc);
		expect(result.errors).toEqual([]);
		expect(result.valid).toBe(true);
	});

	it('subtracts a debt from the total, and refuses one valued below zero', () => {
		const doc = fromCsv(
			'label;nature;currency;amount;asOf\n' +
				'Compte;asset;EUR;10,00;2026-06-24\n' +
				'Prêt;liability;EUR;90000,00;2026-06-24\n',
			{ generatedAt: STAMP }
		);
		expect(netWorth(doc).byCurrency).toEqual([
			{ currency: 'EUR', assets: '10.00', liabilities: '90000.00', net: '-89990.00' }
		]);
		// Subtracted as a negative, -90000 raised the net worth by 90000.
		expect(() =>
			fromCsv('label;nature;currency;amount\nPrêt;liability;EUR;-90000,00\n', {
				generatedAt: STAMP
			})
		).toThrow(/row 2 values a liability below zero/);
	});

	it('writes a text cell a spreadsheet would run as text, and reads it back unchanged', () => {
		const doc = fromCsv('label;institution;amount\n"=HYPERLINK(""x"")";+Banque;-5\n', {
			generatedAt: STAMP
		});
		const csv = toCsv(doc);
		const row = csv.split('\n')[1];
		expect(row).toContain(`'=HYPERLINK`);
		expect(row).toContain(`;'+Banque;`);
		expect(row).toContain(';-5;');
		const back = fromCsv(csv, { generatedAt: STAMP });
		expect((back.holdings as { label: string }[])[0].label).toBe('=HYPERLINK("x")');
	});

	it('keeps a literal leading apostrophe before a formula start across a round trip', () => {
		const doc = fromCsv(`label;amount\n"'=Réserve";5\n"''+x";6\n'abc;7\n`, { generatedAt: STAMP });
		const labels = (d: Record<string, unknown>) =>
			(d.holdings as { label: string }[]).map((h) => h.label);
		expect(labels(doc)).toEqual(['=Réserve', "'+x", "'abc"]);
		const back = fromCsv(toCsv(doc), { generatedAt: STAMP });
		expect(labels(back)).toEqual(labels(doc));
		const literal = fromCsv(toCsv(back), { generatedAt: STAMP });
		expect(labels(literal)).toEqual(labels(doc));
	});

	it('reads and writes a cell of many apostrophes without overflowing', () => {
		const label = `${"'".repeat(20_000)}x`;
		const doc = fromCsv(`label;amount\n${label};1\n`, { generatedAt: STAMP });
		expect((doc.holdings as { label: string }[])[0].label).toBe(label);
		expect(toCsv(doc)).toContain(label);
	});

	it('reads the latest valuations of a large history in one pass', () => {
		const rows = Array.from({ length: 1000 }, (_, i) => `Compte ${i};EUR;${i}`).join('\n');
		const doc = fromCsv(`label;currency;amount\n${rows}\n`, { generatedAt: STAMP });
		const holdings = doc.holdings as { id: string }[];
		doc.valuations = holdings.flatMap((h) =>
			Array.from({ length: 180 }, (_, d) => ({
				id: `${h.id}-${d}`,
				holdingId: h.id,
				asOf: new Date(Date.UTC(2026, 0, 1 + d)).toISOString().slice(0, 10),
				value: { amount: String(d), currency: 'EUR' }
			}))
		);
		const debut = performance.now();
		const net = netWorth(doc);
		expect(performance.now() - debut).toBeLessThan(2000);
		expect(net.byCurrency[0].net).toBe(String(179 * 1000));
	});

	it('counts a container through its leaves, never twice', () => {
		const doc = {
			assetnotation: '0.5.0',
			generatedAt: STAMP,
			baseCurrency: 'EUR',
			holdings: [
				{ id: 'compte', label: 'Compte titres', nature: 'asset' },
				{ id: 'a', label: 'Action A', nature: 'asset', parentId: 'compte' },
				{ id: 'b', label: 'Action B', nature: 'asset', parentId: 'compte' },
				{ id: 'livret', label: 'Livret', nature: 'asset' }
			],
			valuations: [
				{
					id: 'v1',
					holdingId: 'compte',
					asOf: '2026-11-01',
					value: { amount: '100000', currency: 'EUR' }
				},
				{
					id: 'v2',
					holdingId: 'a',
					asOf: '2026-11-01',
					value: { amount: '60000', currency: 'EUR' }
				},
				{
					id: 'v3',
					holdingId: 'b',
					asOf: '2026-11-01',
					value: { amount: '40000', currency: 'EUR' }
				},
				{
					id: 'v4',
					holdingId: 'livret',
					asOf: '2026-11-01',
					value: { amount: '5000', currency: 'EUR' }
				}
			]
		};
		expect(netWorth(doc).byCurrency[0].net).toBe('105000');
		// A child with no valuation contributes zero; the container is still not counted.
		doc.valuations = doc.valuations.filter((v) => v.id !== 'v3');
		const partiel = netWorth(doc);
		expect(partiel.byCurrency[0].net).toBe('65000');
		expect(partiel.unvaluedHoldingIds).toEqual(['b']);
	});

	it('refuses an empty file rather than inventing an empty document', () => {
		expect(() => fromCsv('   \n')).toThrow(/empty/);
	});
});

describe('writing a spreadsheet', () => {
	it('writes one row per holding, with what it was last worth', () => {
		const doc = {
			assetnotation: '0.3.0',
			generatedAt: STAMP,
			institutions: [{ id: 'i1', name: 'Banque' }],
			holdings: [{ id: 'h1', kind: 'checking', nature: 'asset', label: 'Compte', currency: 'EUR' }],
			valuations: [
				{
					id: 'v1',
					holdingId: 'h1',
					asOf: '2026-01-01',
					value: { amount: '1.00', currency: 'EUR' }
				},
				{
					id: 'v2',
					holdingId: 'h1',
					asOf: '2026-06-24',
					value: { amount: '4210.55', currency: 'EUR' }
				}
			]
		};
		const rows = toCsv(doc).trim().split('\n');
		expect(rows).toHaveLength(2);
		// The LATEST valuation, not the first one found.
		expect(rows[1]).toContain('4210.55');
		expect(rows[1]).toContain('2026-06-24');
	});

	it('dates an undated row with the document stamp when no option gives one', () => {
		const doc = fromCsv('label;amount\nCompte;12.50\n');
		const valuations = doc.valuations as { asOf: string }[];
		expect(valuations[0].asOf).toBe(String(doc.generatedAt).slice(0, 10));
		expect(validate(doc).valid).toBe(true);
	});

	it('reads back a label that spans several lines', () => {
		const doc = {
			assetnotation: '0.3.0',
			generatedAt: STAMP,
			holdings: [
				{ id: 'h1', kind: 'checking', nature: 'asset', label: 'Compte\njoint', currency: 'EUR' },
				{ id: 'h2', kind: 'savings', nature: 'asset', label: 'Livret', currency: 'EUR' }
			]
		};
		const back = fromCsv(toCsv(doc), { generatedAt: STAMP });
		const labels = (back.holdings as { label: string }[]).map((h) => h.label);
		expect(labels).toEqual(['Compte\njoint', 'Livret']);
	});

	it('refuses a quote inside an unquoted amount rather than read 1"2"3 as 123', () => {
		expect(() => fromCsv('label;amount\nLivret;1"2"3\n', { generatedAt: STAMP })).toThrow(
			/quote inside an unquoted field/
		);
		expect(() => fromCsv('label;amount\n"Livret"x;12\n', { generatedAt: STAMP })).toThrow(
			/quote inside an unquoted field/
		);
		const quoted = fromCsv('label;amount\n"Livret ""A""";12\n', { generatedAt: STAMP });
		expect((quoted.holdings as { label: string }[])[0].label).toBe('Livret "A"');
	});

	it('refuses an unclosed quote', () => {
		expect(() => fromCsv('label;amount\n"Compte;12\n', { generatedAt: STAMP })).toThrow(
			/unclosed quote/
		);
	});

	/** The CSV line of one holding valued twice: first `newer` at 2.00, then `older` at 1.00. */
	const latestLine = (newer: string, older: string): string => {
		const valuation = (id: string, asOf: string, amount: string) => ({
			id,
			holdingId: 'h1',
			asOf,
			value: { amount, currency: 'EUR' }
		});
		const doc = {
			assetnotation: '0.3.0',
			generatedAt: STAMP,
			holdings: [{ id: 'h1', kind: 'checking', nature: 'asset', label: 'Compte', currency: 'EUR' }],
			valuations: [valuation('v1', newer, '2.00'), valuation('v2', older, '1.00')]
		};
		return toCsv(doc).trim().split('\n')[1];
	};

	it('takes the latest valuation past the millisecond, listed in reverse', () => {
		expect(latestLine('2026-06-24T12:00:00.0009Z', '2026-06-24T12:00:00.0001Z')).toContain('2.00');
	});

	it('takes the latest valuation by instant, offsets included', () => {
		expect(latestLine('2026-06-23T23:30:00Z', '2026-06-24T01:00:00+02:00')).toContain('2.00');
	});

	it('refuses a row wider than its header instead of dropping the cents', () => {
		expect(() => fromCsv('label,amount\nSavings,1234,56\n', { generatedAt: STAMP })).toThrow(
			/row 2 has 3 columns and the header 2/
		);
	});

	it('refuses a header that names a column twice', () => {
		expect(() => fromCsv('label;amount;amount\nSavings;12;13\n', { generatedAt: STAMP })).toThrow(
			/names the column "amount" twice/
		);
	});

	it('refuses a header that names the date column twice, whatever its case', () => {
		expect(() =>
			fromCsv('label;amount;asOf;asOf\nSavings;12;2026-01-01;2026-02-01\n', {
				generatedAt: STAMP
			})
		).toThrow(/names the column "asof" twice/);
	});

	it('refuses a header with neither a label nor an amount column', () => {
		expect(() => fromCsv('libelle;montant\nCompte;12\n', { generatedAt: STAMP })).toThrow(
			/neither a label nor an amount/
		);
	});

	it('keeps an unknown nature for validate to refuse, not as an asset', () => {
		const doc = fromCsv('label;amount;nature\nPret;100;liabilty\n', { generatedAt: STAMP });
		expect((doc.holdings as { nature: string }[])[0].nature).toBe('liabilty');
		expect(validate(doc).valid).toBe(false);
	});

	it('writes the currency of the amount it writes, not the holding one', () => {
		const doc = {
			assetnotation: '0.3.0',
			generatedAt: STAMP,
			holdings: [
				{ id: 'h1', kind: 'brokerage', nature: 'asset', label: 'Titres', currency: 'EUR' }
			],
			valuations: [
				{
					id: 'v1',
					holdingId: 'h1',
					asOf: '2026-06-24',
					value: { amount: '100.00', currency: 'USD' }
				}
			]
		};
		const row = toCsv(doc).trim().split('\n')[1];
		expect(row).toContain('USD');
		expect(row).not.toContain('EUR');
	});

	it('keeps a holding that has never been valued', () => {
		// Dropping it would silently lose an account someone declared.
		const doc = {
			assetnotation: '0.3.0',
			generatedAt: STAMP,
			holdings: [{ id: 'h1', kind: 'other', nature: 'asset', label: 'Coffre' }]
		};
		expect(toCsv(doc).trim().split('\n')).toHaveLength(2);
	});

	it('quotes a label containing the delimiter, so the row survives a round trip', () => {
		const doc = {
			assetnotation: '0.3.0',
			generatedAt: STAMP,
			holdings: [{ id: 'h1', kind: 'other', nature: 'asset', label: 'A; B', currency: 'EUR' }],
			valuations: [
				{
					id: 'v1',
					holdingId: 'h1',
					asOf: '2026-06-24',
					value: { amount: '5.00', currency: 'EUR' }
				}
			]
		};
		const back = fromCsv(toCsv(doc), { generatedAt: STAMP });
		expect((back.holdings as Record<string, unknown>[])[0].label).toBe('A; B');
		expect(
			((back.valuations as Record<string, unknown>[])[0].value as Record<string, unknown>).amount
		).toBe('5.00');
	});
});

describe('what an audit found the reader getting wrong', () => {
	const NESTED =
		'id;label;amount;parentId\na1;Compte titres;100000;\np1;Fonds A;60000;a1\np2;Fonds B;40000;a1\n';

	it('keeps an account and its positions nested through a round trip', () => {
		const doc = fromCsv(NESTED, { generatedAt: STAMP, baseCurrency: 'EUR' });
		const back = fromCsv(toCsv(doc), { generatedAt: STAMP, baseCurrency: 'EUR' });
		expect(validate(back).valid).toBe(true);
		expect(netWorth(back).byCurrency[0].net).toBe('100000');
		const parents = (back.holdings as Record<string, unknown>[]).map((h) => h.parentId);
		expect(parents).toEqual([undefined, 'a1', 'a1']);
	});

	it('points a merged parent at the holding its row landed on', () => {
		const start = fromCsv('id;label;amount\nk7;Compte titres;90000\n', {
			generatedAt: STAMP,
			baseCurrency: 'EUR'
		});
		const { doc } = mergeCsv(start, NESTED, { generatedAt: STAMP, baseCurrency: 'EUR' });
		const holdings = doc.holdings as Record<string, unknown>[];
		expect(holdings.find((h) => h.id === 'a1')).toBeUndefined();
		expect(holdings.find((h) => h.label === 'Fonds A')?.parentId).toBe('k7');
		expect(netWorth(doc).byCurrency[0].net).toBe('100000');
	});

	it('reads a file whose headings are quoted, with no delimiter given', () => {
		const doc = fromCsv('"label","amount"\n"Réserve","100"\n', { generatedAt: STAMP });
		const v = (doc.valuations as Record<string, unknown>[])[0];
		expect((v.value as Record<string, unknown>).amount).toBe('100');
	});

	it('keeps a currency the sheet states as XXX instead of reading it as unstated', () => {
		const empty = fromCsv('label;amount\n', { generatedAt: STAMP });
		const { doc } = mergeCsv(
			{ ...empty, baseCurrency: 'EUR' },
			'label;amount;currency\nRéserve;100;XXX\n',
			{ baseCurrency: 'EUR' }
		);
		const holding = (doc.holdings as Record<string, unknown>[])[0];
		const v = (doc.valuations as Record<string, unknown>[])[0];
		expect(holding.currency).toBe('XXX');
		expect((v.value as Record<string, unknown>).currency).toBe('XXX');
	});

	it('keeps the nature and kind of an existing holding when their cells are empty', () => {
		const start = fromCsv('id;label;amount;nature;kind\nh1;Emprunt;90000;liability;loan\n', {
			generatedAt: STAMP,
			baseCurrency: 'EUR'
		});
		const { doc } = mergeCsv(start, 'id;label;amount;nature;kind\nh1;Emprunt;90000;;\n', {
			generatedAt: STAMP,
			baseCurrency: 'EUR'
		});
		const holding = (doc.holdings as Record<string, unknown>[])[0];
		expect(holding.nature).toBe('liability');
		expect(holding.kind).toBe('loan');
		expect(netWorth(doc).byCurrency[0].net).toMatch(/^-90000/);
	});

	it('still gives an unstated row the base currency', () => {
		const empty = fromCsv('label;amount\n', { generatedAt: STAMP });
		const { doc } = mergeCsv({ ...empty, baseCurrency: 'EUR' }, 'label;amount\nLivret;50\n', {
			baseCurrency: 'EUR'
		});
		expect((doc.holdings as Record<string, unknown>[])[0].currency).toBe('EUR');
	});

	it('keeps the currency of an existing holding when its currency cell is empty', () => {
		const start = fromCsv('id;label;amount;currency\nh1;Brokerage;1000;USD\n', {
			generatedAt: STAMP,
			baseCurrency: 'EUR'
		});
		const { doc } = mergeCsv(start, 'id;label;amount;currency\nh1;Brokerage;900;\n', {
			generatedAt: STAMP,
			baseCurrency: 'EUR'
		});
		const holding = (doc.holdings as Record<string, unknown>[])[0];
		const values = (doc.valuations as Record<string, unknown>[]).map(
			(v) => (v.value as Record<string, unknown>).currency
		);
		expect(holding.currency).toBe('USD');
		expect(values).toEqual(['USD', 'USD']);
	});

	it('never puts a row naming no holding on the existing h1', () => {
		const start = fromCsv('id;label;amount\nh1;Livret;100\n', {
			generatedAt: STAMP,
			baseCurrency: 'EUR'
		});
		const { doc } = mergeCsv(start, 'amount\n900\n', { generatedAt: STAMP, baseCurrency: 'EUR' });
		const holdings = doc.holdings as Record<string, unknown>[];
		const onLivret = (doc.valuations as Record<string, unknown>[]).filter(
			(v) => v.holdingId === 'h1'
		);
		expect(holdings).toHaveLength(2);
		expect(onLivret).toHaveLength(1);
	});

	it('reads a real h1 in the first row as an id the sheet wrote', () => {
		const start = fromCsv('id;label;amount\nh1;Livret;100\n', {
			generatedAt: STAMP,
			baseCurrency: 'EUR'
		});
		expect(() =>
			mergeCsv(start, 'id;label;amount\nh1;Compte titres;900\n', {
				generatedAt: STAMP,
				baseCurrency: 'EUR'
			})
		).toThrow('names another holding');
	});
	it('files a row under the same holding whatever the order of the rows', () => {
		const start = fromCsv('id;label;amount\na;Epargne;50\n', {
			generatedAt: STAMP,
			baseCurrency: 'EUR'
		});
		const options = { generatedAt: STAMP, baseCurrency: 'EUR' };
		const holdersOf = (csv: string): string[] =>
			(mergeCsv(start, csv, options).doc.holdings as Record<string, unknown>[])
				.map((h) => String(h.id))
				.sort();
		expect(holdersOf('id;label;amount\nb;Epargne;100\na;Epargne;200\n')).toEqual(['a', 'b']);
		expect(holdersOf('id;label;amount\na;Epargne;200\nb;Epargne;100\n')).toEqual(['a', 'b']);
	});

	it('never hands a new holding the history of an absent one', () => {
		const start = {
			...fromCsv('id;label;amount\nh2;Livret;100\n', { generatedAt: STAMP, baseCurrency: 'EUR' })
		};
		const dangling = {
			...(start.valuations as Record<string, unknown>[])[0],
			id: 'v-old',
			holdingId: 'h1'
		};
		const withDangling = {
			...start,
			valuations: [...(start.valuations as Record<string, unknown>[]), dangling]
		};
		const { doc } = mergeCsv(withDangling, 'label;amount\nCompte titres;900\n', {
			generatedAt: STAMP,
			baseCurrency: 'EUR'
		});
		const added = (doc.holdings as Record<string, unknown>[]).find(
			(h) => h.label === 'Compte titres'
		);
		expect(added?.id).not.toBe('h1');
		const onAdded = (doc.valuations as Record<string, unknown>[]).filter(
			(v) => v.holdingId === added?.id
		);
		expect(onAdded).toHaveLength(1);
	});
	it('imports a long history in one pass, with the same ids as one row at a time', () => {
		const options = { generatedAt: STAMP, baseCurrency: 'EUR' };
		const start = fromCsv('id;label;amount\nh1;Livret;100\n', options);
		const day = (i: number): string =>
			new Date(Date.UTC(2000, 0, 1) + i * 864e5).toISOString().slice(0, 10);
		let csv = 'id;label;amount;asOf\n';
		for (let i = 0; i < 4000; i++) csv += `h1;Livret;${String(i)};${day(i)}\n`;
		const began = performance.now();
		const { doc, valuations } = mergeCsv(start, csv, options);
		// Quadratic, this took seven seconds; one pass takes a few dozen milliseconds.
		expect(performance.now() - began).toBeLessThan(2000);
		const ids = (doc.valuations as Record<string, unknown>[]).map((v) => v.id);
		expect(valuations).toBe(4000);
		expect(ids).toHaveLength(4001);
		expect(new Set(ids).size).toBe(4001);
		expect(ids.at(-1)).toBe('v4001');
	});
});
