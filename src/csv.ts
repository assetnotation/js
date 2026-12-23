/**
 * The bridge between an Asset Notation document and the spreadsheet people
 * already keep.
 *
 * One row is one holding and what it was last worth. That is the shape everyone
 * already has - a line per account, a label, a balance, a date - and meeting it
 * is the whole point: a format nobody can get their existing numbers into is a
 * format nobody starts using.
 *
 * Two details decide whether this works outside an English-speaking office, and
 * both are handled rather than documented away. A spreadsheet saved from a
 * French, German or Spanish Excel separates its columns with a SEMICOLON and
 * writes decimals with a COMMA, because the comma is already taken. Reading such
 * a file as comma-separated turns every amount into two broken columns. So the
 * delimiter is detected from the text, and an amount is read against the
 * delimiter that was found.
 */

import { supportedVersions, type AssetNotationDocument } from './validate.js';
import { latestValuations } from './document.js';

/** Columns, in the order they are written. `institution` carries a NAME, not an
 *  id: a spreadsheet has "Crédit Mutuel" in it, never "i1". */
export const COLUMNS = [
	'id',
	'label',
	'kind',
	'nature',
	'currency',
	'institution',
	'amount',
	'asOf',
	'source',
	// Last, so the columns before it keep the place they always had. Without it
	// an account and its positions came back as roots and the net worth counted
	// the account twice.
	'parentId'
] as const;

export interface CsvOptions {
	/** Column separator. Defaults to ';' on write (what a European spreadsheet
	 *  opens without a wizard) and to whichever is detected on read. */
	delimiter?: ',' | ';' | '\t';
}

export interface ToCsvOptions extends CsvOptions {
	/** The date or instant the amounts are true for: a later valuation is a
	 *  projection and is not written. Defaults to now. */
	asOf?: string;
}

const misplacedQuote = (): Error =>
	new Error('asset-notation: the CSV has a quote inside an unquoted field');

/** Split one CSV line, honouring quotes: a label may legitimately contain the
 *  delimiter, a quote, or both. A quote opens a field or closes it, nowhere
 *  else: read anywhere, `1"2"3` would come out as the amount 123. */
function splitLine(line: string, delimiter: string): string[] {
	const out: string[] = [];
	let field = '';
	let quoted = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (quoted) {
			if (c === '"') {
				if (line[i + 1] === '"') {
					field += '"'; // an escaped quote inside a quoted field
					i++;
				} else {
					quoted = false;
					if (i + 1 < line.length && line[i + 1] !== delimiter) throw misplacedQuote();
				}
			} else field += c;
			continue;
		}
		if (c === '"') {
			if (field !== '') throw misplacedQuote();
			quoted = true;
		} else if (c === delimiter) {
			out.push(field);
			field = '';
		} else field += c;
	}
	out.push(field);
	return out;
}

/** The records of a CSV text: a line break inside a quoted field belongs to the
 *  field, as `toCsv` writes it, and an unclosed quote is refused rather than
 *  read as the rest of the file. */
function records(text: string): string[] {
	const out: string[] = [];
	let start = 0;
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '"') quoted = !quoted;
		else if ((c === '\n' || (c === '\r' && text[i + 1] !== '\n')) && !quoted) {
			out.push(text.slice(start, i).replace(/\r$/, ''));
			start = i + 1;
		}
	}
	if (quoted) throw new Error('asset-notation: the CSV has an unclosed quote');
	out.push(text.slice(start).replace(/\r$/, ''));
	return out;
}

/** What a spreadsheet reads as a formula when it opens a cell. */
const FORMULA_START = /^[=+\-@\t\r]/;

/** A text cell a spreadsheet would run, kept as text by a leading apostrophe.
 *  Amounts never go through here: a negative figure is a number, not a formula. */
function asText(value: string): string {
	return guarded(value) ? `'${value}` : value;
}

/**
 * What the export protects: a formula start, and a value that already reads as
 * a protected one (`'=Reserve`), so the apostrophe it carries survives the
 * round trip instead of being taken for the exporter's.
 */
function guarded(value: string): boolean {
	// Without recursion: a cell of ten thousand apostrophes must not overflow the stack.
	return FORMULA_START.test(value.replace(/^'+/, ''));
}

/** The apostrophe `asText` put back off, so a file read back is the file written. */
function fromText(value: string): string {
	return value.startsWith("'") && guarded(value.slice(1)) ? value.slice(1) : value;
}

function quote(value: string, delimiter: string): string {
	return /["\n\r]/.test(value) || value.includes(delimiter)
		? `"${value.replaceAll('"', '""')}"`
		: value;
}

/** The delimiter that carves the header into the most columns. Counting on the
 *  header alone is deliberate: a label containing a comma would otherwise vote
 *  for the wrong answer. */
function detectDelimiter(header: string): ',' | ';' | '\t' {
	// A quoted header ("label","amount") cannot be split on a wrong candidate:
	// that candidate is out of the running, not a reason to refuse the file.
	const counts = ([';', ',', '\t'] as const).map((d) => [d, fieldsUnder(header, d)] as const);
	return counts.sort((a, b) => b[1] - a[1])[0][0];
}

function fieldsUnder(header: string, delimiter: string): number {
	try {
		return splitLine(header, delimiter).length;
	} catch {
		return 0;
	}
}

/**
 * An amount as the format wants it: a decimal STRING, so no float ever rounds
 * someone's balance. A comma is read as the decimal mark only when it cannot be
 * the column separator, and spaces - including the narrow no-break space French
 * spreadsheets use for thousands - are dropped.
 */
function amountOf(raw: string, delimiter: string, mark?: DecimalMark): string {
	// \u00A0 (no-break) and \u202F (narrow no-break) are the spaces a spreadsheet
	// writes between thousands. Written as escapes on purpose: the characters
	// themselves are invisible in a diff, and a linter is right to refuse them.
	const cleaned = raw.replace(/[\s\u00A0\u202F]/g, '').trim();
	if (cleaned === '') return '';
	const alone = groupedAlone(cleaned, mark);
	if (alone !== undefined) return alone;
	if (delimiter !== ',' && cleaned.includes(',') && !cleaned.includes('.')) {
		return cleaned.replace(',', '.');
	}
	// Both marks are present, so one groups thousands and the other is the
	// decimal point. Which is which is decided by POSITION, never by locale: the
	// rightmost of the two is always the decimal mark, because no notation puts a
	// thousands separator after it. "1,234.56" and "1.234,56" are the same
	// number, and reading the second as the first divides a balance by a thousand
	// without anything failing.
	const lastComma = cleaned.lastIndexOf(',');
	const lastDot = cleaned.lastIndexOf('.');
	if (lastComma !== -1 && lastDot !== -1) {
		const [group, decimal] = lastComma > lastDot ? ['.', ','] : [',', '.'];
		const [whole, fraction] = splitAt(cleaned, cleaned.lastIndexOf(decimal));
		// "1,23.45" is a typo, not 123.45: a misplaced group is kept as written,
		// for `validate` to refuse.
		if (!groupedByThousands(whole, group)) return cleaned;
		return `${whole.replaceAll(group, '')}.${fraction}`;
	}
	return cleaned;
}

type DecimalMark = ',' | '.';

/** An amount that holds one kind of mark, and only as groups of thousands:
 *  `1.250.000` always, `250.000` once the file has shown its decimals are commas. */
function groupedAlone(cleaned: string, mark: DecimalMark | undefined): string | undefined {
	const marks = new Set(cleaned.match(/[.,]/g) ?? []);
	if (marks.size !== 1) return undefined;
	const [group] = marks;
	const groups = cleaned.split(group).length - 1;
	const known = mark !== undefined && mark !== group;
	if (!(groups > 1 || known) || !groupedByThousands(cleaned, group)) return undefined;
	return cleaned.replaceAll(group, '');
}

/**
 * The mark a file writes before its decimals, when its own amounts say so:
 * `12.500,50` and `91,32` answer, `250.000` alone does not. Two amounts that
 * disagree settle nothing.
 */
function decimalMarkOf(amounts: string[]): DecimalMark | undefined {
	const seen = new Set<DecimalMark>();
	for (const amount of amounts) {
		const last = /[.,](?=[^.,]*$)/.exec(amount);
		if (last === null) continue;
		const other = last[0] === ',' ? '.' : ',';
		const decimals = /^\d*/.exec(amount.slice(last.index + 1))?.[0].length;
		const once = amount.indexOf(last[0]) === last.index;
		if (once && (amount.includes(other) || decimals !== 3)) seen.add(last[0] as DecimalMark);
	}
	return seen.size === 1 ? [...seen][0] : undefined;
}

function splitAt(text: string, index: number): [string, string] {
	return [text.slice(0, index), text.slice(index + 1)];
}

/** True when every group after the first holds exactly three digits. */
function groupedByThousands(whole: string, group: string): boolean {
	const [head, ...rest] = whole.replace(/^[-+]/, '').split(group);
	return /^\d{1,3}$/.test(head) && rest.every((part) => /^\d{3}$/.test(part));
}

/** The currency signs a spreadsheet's currency format prints, and the one each
 *  can only mean. The yen sign is absent on purpose: it is also the yuan's. */
const SIGNS: Readonly<Record<string, string>> = { '\u20AC': 'EUR', '\u00A3': 'GBP', $: 'USD' };

/** The currencies a `$` stands for at home: under such a base it is that one. */
const DOLLARS = new Set(
	'USD CAD AUD NZD SGD HKD TWD BSD BBD BMD BND BZD FJD GYD JMD KYD LRD NAD SBD SRD TTD XCD ARS CLP COP MXN UYU'.split(
		' '
	)
);

const signOf = (sign: string, dollar: string | undefined): string | undefined =>
	sign === '$' && dollar !== undefined && DOLLARS.has(dollar) ? dollar : SIGNS[sign];

/** The hundredths some exchanges quote in, by the code a price list prints. */
const HUNDREDTHS: Readonly<Record<string, string>> = {
	GBp: 'GBP',
	GBX: 'GBP',
	ZAc: 'ZAR',
	ILa: 'ILS'
};

/** The currency a column names: an ISO code in any case, or one of the signs
 *  a spreadsheet writes in its own currency column. */
function currencyOf(column: string, dollar: string | undefined): string {
	return signOf(column, dollar) ?? HUNDREDTHS[column] ?? column.toUpperCase();
}

/** A hundredth of a decimal string, exact: `2500` is `25.00`. */
function hundredthOf(amount: string): string {
	const parts = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amount);
	if (parts === null) return amount;
	const [, sign, whole, fraction = ''] = parts;
	const digits = whole.padStart(3, '0');
	return `${sign}${digits.slice(0, -2).replace(/^0+(?=\d)/, '')}.${digits.slice(-2)}${fraction}`;
}

/** A sign or an ISO code printed at one end of an amount: `12345,67\u20AC`,
 *  `$1,234.50`, `EUR 1 000`. Spaces are already gone when this runs. */
function currencyMark(
	cleaned: string,
	dollar: string | undefined
): { mark: string; currency: string } | undefined {
	for (const at of [cleaned.slice(0, 1), cleaned.slice(-1)]) {
		const currency = signOf(at, dollar);
		if (currency !== undefined) return { mark: at, currency };
	}
	for (const at of [cleaned.slice(0, 3), cleaned.slice(-3)]) {
		if (/^[A-Z]{3}$/.test(at)) return { mark: at, currency: at };
	}
	return undefined;
}

/** What the whole file says of how each of its amounts reads. */
interface Reading {
	delimiter: string;
	baseCurrency: string | undefined;
	/** The currency a bare `$` stands for, when the caller named a dollar. */
	dollar: string | undefined;
	mark: DecimalMark | undefined;
}

/**
 * The amount of a row and the currency it is in.
 *
 * A spreadsheet in a currency format exports `12 345,67 \u20AC`, and the sign
 * used to stay glued to the number, which made every such row an invalid
 * document. The sign is dropped only when it agrees with the row's currency -
 * the column when there is one, else the sign itself, which is more specific
 * than a document default. When the two disagree the raw text is kept, so the
 * contradiction surfaces in `validate` instead of a balance silently changing
 * currency.
 */
function amountAndCurrency(
	rawAmount: string,
	column: string,
	{ delimiter, baseCurrency, dollar, mark }: Reading
): { amount: string; currency: string } {
	const cleaned = rawAmount.replace(/[\s\u00A0\u202F]/g, '');
	const found = currencyMark(cleaned, dollar);
	const currency = column || found?.currency || baseCurrency || 'EUR';
	if (found === undefined) return { amount: amountOf(cleaned, delimiter, mark), currency };
	if (found.currency !== currency) return { amount: cleaned, currency };
	const bare = cleaned.startsWith(found.mark)
		? cleaned.slice(found.mark.length)
		: cleaned.slice(0, -found.mark.length);
	return { amount: amountOf(bare, delimiter, mark), currency };
}

/**
 * A date as the format wants it, `YYYY-MM-DD`, from the shapes a spreadsheet
 * writes. An ISO date passes through. `24/06/2026` and `24.06.2026` are read
 * day first, `06/24/2026` month first. When both readings are possible, the
 * delimiter decides, as it does for an amount: a semicolon comes from a
 * European spreadsheet, which writes the day first. Anything else is kept as
 * written, for `validate` to refuse.
 */
function dateOf(raw: string, delimiter: string, order?: FromCsvOptions['dateOrder']): string {
	const parts = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(raw);
	if (!parts) return raw;
	const [, first, second, year] = parts;
	if (order !== undefined) {
		const month = order === 'day-first' ? second : first;
		if (Number(month) > 12) return raw;
	}
	const dayFirst =
		order === undefined
			? Number(first) > 12 || (Number(second) <= 12 && delimiter !== ',')
			: order === 'day-first';
	const [day, month] = dayFirst ? [first, second] : [second, first];
	return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

/** Write the document as a spreadsheet: one row per holding, with what it was
 *  last worth. Holdings with no valuation keep their row, with empty amount and
 *  date - dropping them would silently lose an account someone declared. */
export function toCsv(doc: AssetNotationDocument, options: ToCsvOptions = {}): string {
	const delimiter = options.delimiter ?? ';';
	const institutions = new Map<string, string>();
	for (const raw of Array.isArray(doc.institutions) ? doc.institutions : []) {
		const inst = raw as Record<string, unknown>;
		if (typeof inst.id === 'string') institutions.set(inst.id, String(inst.name ?? inst.id));
	}

	const lines = [COLUMNS.join(delimiter)];
	const latest = latestValuations(doc, options.asOf ?? new Date().toISOString());
	for (const raw of Array.isArray(doc.holdings) ? doc.holdings : []) {
		const h = raw as Record<string, unknown>;
		const v = latest.get(h.id);
		const value = (v?.value ?? {}) as Record<string, unknown>;
		const row = [
			asText(String(h.id ?? '')),
			asText(String(h.label ?? '')),
			asText(String(h.kind ?? '')),
			asText(String(h.nature ?? '')),
			// The amount is the valuation's, so its currency must be too: a
			// holding kept in EUR but valued in USD exported a USD figure as EUR.
			asText(String(value.currency ?? h.currency ?? doc.baseCurrency ?? '')),
			asText(institutions.get(String(h.institutionId ?? '')) ?? ''),
			String(value.amount ?? ''),
			String(v?.asOf ?? ''),
			asText(String(v?.source ?? '')),
			asText(String(h.parentId ?? ''))
		];
		lines.push(row.map((f) => quote(f, delimiter)).join(delimiter));
	}
	return lines.join('\n') + '\n';
}

/** An empty nature is an asset, the common case; a word that is neither is
 *  kept as written, so `validate` refuses it instead of a debt turning into an
 *  asset over a typo. */
function natureOf(raw: string): string {
	const nature = raw.toLowerCase();
	return nature === '' ? 'asset' : nature;
}

export interface FromCsvOptions extends CsvOptions {
	/** Stamped as the document's `generatedAt`. Given rather than read from the
	 *  clock so the same input always produces the same bytes, which is what
	 *  lets a converted file be diffed or committed. */
	generatedAt?: string;
	/** The version to declare. Defaults to the newest this build validates. */
	version?: string;
	baseCurrency?: string;
	/** How a slashed date reads when both orders are possible. Without it the
	 *  delimiter decides (a semicolon reads day first), which turns a French
	 *  `03/06/2026` in a comma-separated file into the 6th of March. A date the
	 *  given order cannot read is kept as written, for `validate` to refuse. */
	dateOrder?: 'day-first' | 'month-first';
}

/**
 * Read a spreadsheet into a document. Rows whose every cell is empty are
 * skipped, which is what the blank lines at the bottom of every real export
 * are; anything else is kept, because deciding a row is meaningless is the
 * user's call and not this function's.
 */
/** The lower-cased column names of a CSV's header, as `fromCsv` reads them. */
export function csvColumns(text: string, delimiter?: ',' | ';' | '\t'): string[] {
	const first = records(text).find((l) => l.trim() !== '');
	if (first === undefined) return [];
	return namesOf(splitLine(first, delimiter ?? detectDelimiter(first)));
}

/** The words a sheet uses for a column this format names otherwise. */
const ALSO_NAMED: Readonly<Record<string, string>> = {
	balance: 'amount',
	value: 'amount',
	date: 'asof'
};

/** The columns of a header, in lower case and under the name they are read by.
 *  A sheet that has the column itself keeps its `date` or `value` to itself. */
function namesOf(cells: string[]): string[] {
	const header = cells.map((h) => h.trim().toLowerCase());
	return header.map((name) => {
		const read = ALSO_NAMED[name];
		return read === undefined || header.includes(read) ? name : read;
	});
}

export function fromCsv(text: string, options: FromCsvOptions = {}): AssetNotationDocument {
	return readCsv(text, options).doc;
}

/** The fields a row left blank and the reader filled with its default. */
const BLANK_DEFAULTS = ['kind', 'nature'] as const;

/**
 * `fromCsv`, plus, for each holding in order, the defaulted fields whose cell
 * was EMPTY: a merge must not read `nature` left blank as a stated `asset`,
 * nor an `id` the reader minted as one the sheet wrote.
 */
export function readCsv(
	text: string,
	options: FromCsvOptions = {},
	dollar = options.baseCurrency
): { doc: AssetNotationDocument; blank: ReadonlySet<string>[] } {
	const lines = records(text).filter((l) => l.trim() !== '');
	if (lines.length === 0) throw new Error('asset-notation: the CSV is empty');

	// Read once: the document's stamp and the date of an undated row must be
	// the same instant, and the row's was empty when no option was given.
	const generatedAt = options.generatedAt ?? new Date().toISOString();
	const delimiter = options.delimiter ?? detectDelimiter(lines[0]);
	const header = namesOf(splitLine(lines[0], delimiter));
	if (!header.includes('label') && !header.includes('amount')) {
		throw new Error('asset-notation: the CSV has neither a label nor an amount column');
	}
	const known = new Set<string>(COLUMNS.map((c) => c.toLowerCase()));
	const unknown = header.filter((name) => name !== '' && !known.has(name));
	if (!header.includes('amount') && unknown.length > 0) {
		throw new Error(
			`asset-notation: the CSV has no amount column, and "${unknown.join('", "')}" is not read; the columns are ${COLUMNS.join(', ')}`
		);
	}
	// Two columns of one name: only the first was read, the second dropped unseen.
	// The header is read in lower case, so `asOf` is looked for as `asof`.
	const twice = COLUMNS.map((c) => c.toLowerCase()).find(
		(c) => header.indexOf(c) !== header.lastIndexOf(c)
	);
	if (twice) throw new Error(`asset-notation: the CSV header names the column "${twice}" twice`);
	const at = (row: string[], name: string): string => {
		const i = header.indexOf(name);
		return i === -1 ? '' : fromText((row[i] ?? '').trim());
	};

	const holdings: Record<string, unknown>[] = [];
	const blank: ReadonlySet<string>[] = [];
	const valuations: Record<string, unknown>[] = [];
	const institutions = new Map<string, string>();

	const rows = lines.slice(1).map((line) => splitLine(line, delimiter));
	const mark = decimalMarkOf(rows.map((row) => at(row, 'amount').replace(/[\s\u00A0\u202F]/g, '')));
	const reading: Reading = { delimiter, baseCurrency: options.baseCurrency, dollar, mark };

	for (const [index, row] of rows.entries()) {
		const i = index + 1;
		// A row wider than its header is a value split by the delimiter (`1234,56`
		// under a comma header); reading it would drop the cents without a word.
		if (row.length > header.length) {
			throw new Error(
				`asset-notation: row ${i + 1} has ${row.length} columns and the header ${header.length}`
			);
		}
		const label = at(row, 'label');
		const named = at(row, 'currency');
		const stated = amountAndCurrency(at(row, 'amount'), currencyOf(named, dollar), reading);
		const { currency } = stated;
		const amount = named in HUNDREDTHS ? hundredthOf(stated.amount) : stated.amount;
		// A holding with an id but no label nor valuation is one `toCsv` wrote:
		// only a row with nothing in any cell is padding.
		if (row.every((cell) => cell.trim() === '')) continue;
		const nature = natureOf(at(row, 'nature'));

		const id = at(row, 'id') || `h${holdings.length + 1}`;
		const holding: Record<string, unknown> = {
			id,
			kind: at(row, 'kind') || 'other',
			// A row that does not say is an asset: that is what a spreadsheet of
			// balances is, and a wrong "liability" would flip a net worth.
			nature,
			currency
		};
		if (label !== '') holding.label = label;
		const parentId = at(row, 'parentid');
		if (parentId !== '') holding.parentId = parentId;

		const name = at(row, 'institution');
		if (name !== '') {
			let instId = [...institutions].find(([, n]) => n === name)?.[0];
			if (!instId) {
				instId = `i${institutions.size + 1}`;
				institutions.set(instId, name);
			}
			holding.institutionId = instId;
		}
		holdings.push(holding);
		// `id` too: a minted `h1` is not a row naming the holding `h1`.
		blank.push(new Set([...BLANK_DEFAULTS, 'id'].filter((field) => at(row, field) === '')));

		// The format carries a debt as what is owed, zero or more, and the net
		// worth subtracts it: a negative one would raise the total. Reading its
		// absolute value would guess, and turn an overpaid loan into a debt.
		if (nature === 'liability' && amount.startsWith('-')) {
			throw new Error(
				`asset-notation: row ${i + 1} values a liability below zero (${amount}); write what is owed as a positive amount`
			);
		}
		if (amount !== '') {
			const valuation: Record<string, unknown> = {
				id: `v${valuations.length + 1}`,
				holdingId: id,
				asOf: dateOf(at(row, 'asof'), delimiter, options.dateOrder) || generatedAt.slice(0, 10),
				value: { amount, currency }
			};
			const source = at(row, 'source');
			if (source !== '') valuation.source = source;
			valuations.push(valuation);
		}
	}

	const doc: AssetNotationDocument = {
		assetnotation: options.version ?? supportedVersions().at(-1),
		generatedAt,
		generator: { name: 'asset-notation', version: 'js' }
	};
	if (options.baseCurrency) doc.baseCurrency = options.baseCurrency;
	if (institutions.size > 0) {
		doc.institutions = [...institutions].map(([id, name]) => ({ id, name }));
	}
	doc.holdings = holdings;
	if (valuations.length > 0) doc.valuations = valuations;
	return { doc, blank };
}
