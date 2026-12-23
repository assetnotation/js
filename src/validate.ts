/**
 * Validate an Asset Notation document.
 *
 * Two layers, because one of them cannot be a JSON Schema. The schema answers
 * for shape, and is chosen by the version the document itself declares, matched
 * on major.minor - a document says what it is, and is judged against that.
 *
 * The second layer is the document-level rules a schema has no way to express:
 * an id used twice inside one collection is an error, and a reference that
 * points at nothing is a NOTE rather than an error. That second rule is
 * deliberate and it is the interesting one: any subset of a valid document is
 * itself valid, so a statement listing three accounts out of twelve, or one that
 * names an institution it does not describe, is a legitimate partial
 * disclosure - not a broken file. Reporting it as an error would make the format
 * unusable for exactly the sharing it exists to allow.
 */

import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A value as text for a message. `String()` throws on an object whose
 *  `toString` was replaced, and an untrusted document may carry one. */
const printed = (value: unknown): string => {
	if (typeof value === 'string') return value;
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		// A bigint, a value holding itself, or one nested past the stack.
		return `[${typeof value}]`;
	}
};

/** Collections whose members carry an `id` unique within that collection. */
const COLLECTIONS = [
	'subjects',
	'institutions',
	'holdings',
	'instruments',
	'valuations',
	'transactions'
] as const;

type Collection = (typeof COLLECTIONS)[number];

/** A document, kept deliberately loose: validating is this module's job, and a
 *  strict type here would refuse the malformed input it exists to report on. */
export type AssetNotationDocument = Record<string, unknown> & { assetnotation?: unknown };

export interface ValidationResult {
	/** Shape is valid AND no document-level error. Notes do not affect it. */
	valid: boolean;
	/** The schema version the document was judged against, or null when none matched. */
	schemaVersion: string | null;
	/** Anything that makes the document invalid, in reading order. */
	errors: string[];
	/** True observations that are not faults, chiefly unresolved references. */
	notes: string[];
}

const here = dirname(fileURLToPath(import.meta.url));

/** Schemas ship with the package. A validator that reaches the network to learn
 *  what is valid is useless in the places this format is meant to travel. */
function schemaRoot(): string {
	for (const candidate of [join(here, '..', 'schema'), join(here, '..', '..', 'schema')]) {
		try {
			readdirSync(candidate);
			return candidate;
		} catch {
			/* try the next one: the layout differs between the sources and the build */
		}
	}
	throw new Error('asset-notation: bundled schemas not found');
}

const validators = new Map<string, { version: string; validate: ValidateFunction }>();

/** Numeric order of version folders, so "0.10.0" follows "0.9.0" and the last
 *  one is the newest. */
function byVersion(a: string, b: string): number {
	const [x, y] = [a, b].map((v) => v.split('.').map(Number));
	return x[0] - y[0] || x[1] - y[1] || (x[2] ?? 0) - (y[2] ?? 0);
}

function load(): Map<string, { version: string; validate: ValidateFunction }> {
	if (validators.size > 0) return validators;
	const root = schemaRoot();
	for (const version of readdirSync(root).sort(byVersion)) {
		const file = join(root, version, 'asset-notation.schema.json');
		const schema = JSON.parse(readFileSync(file, 'utf8')) as object;
		const ajv = new Ajv2020({ allErrors: true, strict: false });
		addFormats(ajv);
		validators.set(version.split('.').slice(0, 2).join('.'), {
			version,
			validate: ajv.compile(schema)
		});
	}
	return validators;
}

/** Every schema version this build can judge a document against, oldest first. */
export function supportedVersions(): string[] {
	return [...load().values()].map((v) => v.version);
}

/** Any top-level array of entities. Takes a plain name rather than a
 *  `Collection`: `ownership` is walked for its references but carries no id of
 *  its own, so it is not one of the collections whose ids must be unique. */
const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

function list(doc: AssetNotationDocument, name: string): Record<string, unknown>[] {
	const value = doc[name];
	// A null or a scalar in a collection is the schema's error to report; the
	// checks below read fields, and must not throw instead of answering.
	return Array.isArray(value) ? value.filter(isObject) : [];
}

/** Whether a declared `major.minor` is at least `floor`: a rule a release adds
 *  judges the documents of that release on, never an archive written before. */
function atLeast(majorMinor: string, floor: string): boolean {
	const [a, b] = majorMinor.split('.').map(Number);
	const [c, d] = floor.split('.').map(Number);
	return a > c || (a === c && b >= d);
}

function integrity(
	doc: AssetNotationDocument,
	majorMinor: string
): { errors: string[]; notes: string[] } {
	const errors: string[] = [];
	const notes: string[] = [];
	const ids: Record<Collection, Set<string>> = {} as Record<Collection, Set<string>>;

	for (const name of COLLECTIONS) {
		const seen = new Set<string>();
		for (const entity of list(doc, name)) {
			const id = entity.id;
			if (typeof id !== 'string') continue; // shape is the schema's job, not this one's
			if (seen.has(id)) errors.push(`duplicate id "${id}" in ${name}`);
			seen.add(id);
		}
		ids[name] = seen;
	}

	const ref = (from: string, field: string, id: unknown, target: Collection): void => {
		if (typeof id === 'string' && !ids[target].has(id)) {
			notes.push(`${from}.${field} "${id}" does not resolve to ${target} (partial disclosure)`);
		}
	};

	for (const h of list(doc, 'holdings')) {
		const from = `holding ${printed(h.id)}`;
		ref(from, 'parentId', h.parentId, 'holdings');
		ref(from, 'institutionId', h.institutionId, 'institutions');
		ref(from, 'instrumentId', h.instrumentId, 'instruments');
		if (Array.isArray(h.links)) {
			for (const link of h.links.filter(isObject)) {
				ref(from, `link[${printed(link.rel)}].holdingId`, link.holdingId, 'holdings');
			}
		}
	}
	for (const v of list(doc, 'valuations')) {
		ref(`valuation ${printed(v.id)}`, 'holdingId', v.holdingId, 'holdings');
	}
	for (const t of list(doc, 'transactions')) {
		const from = `transaction ${printed(t.id)}`;
		ref(from, 'holdingId', t.holdingId, 'holdings');
		ref(from, 'counterpartHoldingId', t.counterpartHoldingId, 'holdings');
		ref(from, 'instrumentId', t.instrumentId, 'instruments');
	}
	for (const o of list(doc, 'ownership')) {
		ref('ownership', 'subjectId', o.subjectId, 'subjects');
		ref('ownership', 'holdingId', o.holdingId, 'holdings');
	}
	// Each rule judges the versions that state it, as the specification's own
	// validator does: an archive valid under 0.3.0 stays valid.
	if (atLeast(majorMinor, '0.4')) errors.push(...parentCycles(doc), ...ownershipOverlaps(doc));
	if (atLeast(majorMinor, '0.5')) errors.push(...negativeLiabilities(doc));
	notes.push(...overSharedHoldings(doc));
	return { errors, notes };
}

/** A liability valued below zero (specification section 5.3, since 0.5.0): the
 *  derivation subtracts a liability, so a negative outstanding would count the
 *  debt as an asset. A valuation whose holding is absent is not judged: its
 *  nature is unknown. */
function negativeLiabilities(doc: AssetNotationDocument): string[] {
	const liabilities = new Set(
		list(doc, 'holdings')
			.filter((h) => h.nature === 'liability')
			.map((h) => h.id)
	);
	return list(doc, 'valuations')
		.filter((v) => {
			const value = isObject(v.value) ? v.value : {};
			return liabilities.has(v.holdingId) && /^\s*-[^1-9]*[1-9]/.test(printed(value.amount ?? ''));
		})
		.map(
			(v) =>
				`negative liability value: valuation "${printed(v.id)}" of holding "${printed(v.holdingId)}"`
		);
}

/** A holding whose chain of parents comes back to itself: an integrity error
 *  (specification section 4), since the derivation walks the chain and a loop
 *  has no root. */
function parentCycles(doc: AssetNotationDocument): string[] {
	const parentOf = new Map<string, string>();
	for (const h of list(doc, 'holdings')) {
		if (typeof h.id === 'string' && typeof h.parentId === 'string') parentOf.set(h.id, h.parentId);
	}
	const cycleOf = cyclesOf(parentOf);
	const errors: string[] = [];
	for (const start of parentOf.keys()) {
		const cycle = cycleOf.get(start);
		if (cycle) errors.push(`parent cycle: ${loopFrom(cycle, start, parentOf)} -> ${start}`);
	}
	return errors;
}

/** The longest loop spelled out in full; past it, the first holdings and the count. One
 *  message per holding stays short, so a loop of N holdings costs N, not N squared. */
const LOOP_SHOWN = 8;

function loopFrom(cycle: string[], start: string, parentOf: Map<string, string>): string {
	const shown = [start];
	for (
		let next = parentOf.get(start);
		next !== start && next !== undefined && shown.length < LOOP_SHOWN;
		next = parentOf.get(next)
	)
		shown.push(next);
	return cycle.length <= LOOP_SHOWN
		? shown.join(' -> ')
		: `${shown.join(' -> ')} -> ... (${cycle.length} holdings)`;
}

/** Each holding on a parent loop, with that loop in parent order. Every holding
 *  is walked once: a long chain without a loop costs its length, not its cube. */
function cyclesOf(parentOf: Map<string, string>): Map<string, string[]> {
	const done = new Set<string>();
	const cycleOf = new Map<string, string[]>();
	for (const start of parentOf.keys()) {
		const path: string[] = [];
		const onPath = new Map<string, number>();
		let node: string | undefined = start;
		while (node !== undefined && !done.has(node) && !onPath.has(node)) {
			onPath.set(node, path.length);
			path.push(node);
			node = parentOf.get(node);
		}
		if (node !== undefined && onPath.has(node)) {
			const cycle = path.slice(onPath.get(node));
			for (const member of cycle) cycleOf.set(member, cycle);
		}
		for (const visited of path) done.add(visited);
	}
	return cycleOf;
}

/** Group in place: copying the group on every row is quadratic on a large import. */
function appendTo<T>(groups: Map<string, T[]>, key: string, item: T): void {
	const group = groups.get(key);
	if (group) group.push(item);
	else groups.set(key, [item]);
}

/** Two ownership rows of one subject on one holding whose intervals overlap
 *  (specification section 5.7). A calendar date compares as text: YYYY-MM-DD
 *  sorts as it dates. An absent `from` is since always, an absent `until` is
 *  still holding. */
function ownershipOverlaps(doc: AssetNotationDocument): string[] {
	const rows = new Map<string, Record<string, unknown>[]>();
	for (const o of list(doc, 'ownership')) {
		if (typeof o.subjectId !== 'string' || typeof o.holdingId !== 'string') continue;
		const key = `${o.subjectId}\u0000${o.holdingId}`;
		appendTo(rows, key, o);
	}
	const bound = (v: unknown): string => (typeof v === 'string' ? v : '');
	const errors: string[] = [];
	for (const rowsOfOne of rows.values()) {
		const sorted = [...rowsOfOne].sort((a, b) => bound(a.from).localeCompare(bound(b.from)));
		for (let i = 1; i < sorted.length; i++) {
			const previous = sorted[i - 1];
			const current = sorted[i];
			if (previous.until === undefined || bound(current.from) < bound(previous.until)) {
				errors.push(
					`ownership of holding "${printed(current.holdingId)}" by "${printed(current.subjectId)}" overlaps: [${bound(previous.from)}, ${bound(previous.until)}) and [${bound(current.from)}, ${bound(current.until)})`
				);
			}
		}
	}
	return errors;
}

const DECIMAL = /^\d+(\.\d+)?$/;

/** The exact sum of decimal strings, scaled to integers on the longest
 *  fraction: no float ever rounds an ownership share. */
function sumOfDecimals(values: string[]): { total: bigint; scale: number } {
	let scale = 0;
	for (const v of values) scale = Math.max(scale, v.split('.')[1]?.length ?? 0);
	const total = values.reduce((acc, v) => {
		const [whole, fraction = ''] = v.split('.');
		return acc + BigInt(whole + fraction.padEnd(scale, '0'));
	}, 0n);
	return { total, scale };
}

/** A holding whose ownership shares add up to more than the whole of it. The
 *  specification says they SHOULD sum to at most 1; a consumer would count
 *  the excess in a household total. */
function overSharedHoldings(doc: AssetNotationDocument): string[] {
	const rowsOf = new Map<string, Record<string, unknown>[]>();
	for (const o of list(doc, 'ownership')) {
		if (typeof o.holdingId !== 'string' || typeof o.share !== 'string' || !DECIMAL.test(o.share)) {
			continue; // shape is the schema's job
		}
		appendTo(rowsOf, o.holdingId, o);
	}
	const notes: string[] = [];
	for (const [holdingId, rows] of rowsOf) {
		const shares = heaviestConcurrentShares(rows);
		const { total, scale } = sumOfDecimals(shares);
		if (total > 10n ** BigInt(scale)) {
			notes.push(`ownership of holding "${holdingId}" sums to ${shares.join(' + ')}, above 1`);
		}
	}
	return notes;
}

/** The shares held at the same time that weigh the most. Two owners in
 *  succession never hold together, so only rows alive at one instant add up;
 *  that instant is always the start of one of them. One sweep over the starts
 *  and ends in date order: an imported document of many rows stays linear. */
function heaviestConcurrentShares(rows: Record<string, unknown>[]): string[] {
	const bound = (v: unknown): string => (typeof v === 'string' ? v : '');
	const alive = (row: Record<string, unknown>, at: string): boolean =>
		bound(row.from) <= at && (row.until === undefined || at < bound(row.until));
	// A row that ends where it starts, or before, is alive at no instant.
	const live = rows.filter((row) => row.until === undefined || bound(row.from) < bound(row.until));
	const { scale } = sumOfDecimals(live.map((row) => String(row.share)));
	const scaled = (row: Record<string, unknown>): bigint =>
		sumOfDecimals([String(row.share), `0.${'0'.repeat(scale)}`]).total;
	// At one date, the rows ending there go before the ones starting there.
	const events = live.flatMap((row) => {
		const start = { at: bound(row.from), ends: 0, weight: scaled(row) };
		return row.until === undefined
			? [start]
			: [start, { at: bound(row.until), ends: 1, weight: -start.weight }];
	});
	events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : b.ends - a.ends));
	let total = 0n;
	let most: { total: bigint; at: string } | null = null;
	for (const [i, event] of events.entries()) {
		total += event.weight;
		const lastOfItsDate = events[i + 1]?.at !== event.at;
		if (lastOfItsDate && event.ends === 0 && (most === null || total > most.total)) {
			most = { total, at: event.at };
		}
	}
	if (most === null) return [];
	const at = most.at;
	return live.filter((row) => alive(row, at)).map((row) => String(row.share));
}

/**
 * Judge a document. Never throws on a malformed one: reporting what is wrong is
 * the whole point, and a thrown error would force every caller to wrap it.
 */
export function validate(doc: unknown): ValidationResult {
	if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
		return { valid: false, schemaVersion: null, errors: ['not a JSON object'], notes: [] };
	}
	const document = doc as AssetNotationDocument;
	const declared = printed(document.assetnotation ?? '');
	const majorMinor = declared.split('.').slice(0, 2).join('.');
	const entry = load().get(majorMinor);
	if (!entry) {
		return {
			valid: false,
			schemaVersion: null,
			errors: [
				declared === ''
					? 'no "assetnotation" version declared'
					: `no bundled schema for declared version "${declared}" (this build has ${supportedVersions().join(', ')})`
			],
			notes: []
		};
	}

	const errors: string[] = [];
	if (!entry.validate(document)) {
		for (const err of entry.validate.errors ?? []) {
			errors.push(`${err.instancePath || '/'} ${err.message ?? 'is invalid'}`);
		}
	}
	const rules = integrity(document, majorMinor);
	errors.push(...rules.errors);

	return { valid: errors.length === 0, schemaVersion: entry.version, errors, notes: rules.notes };
}
