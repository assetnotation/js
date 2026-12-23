/**
 * Reading a document that may be malformed. These helpers answer rather than
 * throw on a missing or mistyped collection: judging the shape is the
 * validator's job, and everything else must still be able to look.
 */

import type { AssetNotationDocument } from './validate.js';

export type Entity = Record<string, unknown>;

export const isObject = (v: unknown): v is Entity =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/** A field that should be text, as text; anything else is nothing. */
export const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The objects of a top-level collection; empty when it is absent or not a list. */
export function entities(doc: AssetNotationDocument, name: string): Entity[] {
	const value = doc[name];
	return Array.isArray(value) ? value.filter(isObject) : [];
}

/** The instant a date names, so `2026-06-24T01:00:00+02:00` sorts before
 *  `2026-06-23T23:30:00Z` as it should; a text order said otherwise. A date
 *  alone is its UTC midnight; an unreadable one sorts first. */
export function instantOf(asOf: unknown): number {
	const written = typeof asOf === 'string' ? asOf : '';
	// Both are valid here and `Date.parse` refuses them, which made the newest
	// valuation the oldest: a leap second, and an offset in hours alone.
	const leap = /:60(?=[.Zz+-]|$)/.test(written);
	const readable = written
		.replace(/:60(?=[.Zz+-]|$)/, ':59')
		.replace(/(\d[+-]\d{2})$/, offsetInFull);
	const t = Date.parse(readable);
	return Number.isNaN(t) ? -Infinity : t + (leap ? 1000 : 0);
}

/** `+02` as `+02:00`; the end of a plain date is left as it is. */
const offsetInFull = (end: string, _tail: string, at: number, whole: string): string =>
	/T/i.test(whole.slice(0, at)) ? `${end}:00` : end;

const DAY_MS = 86_400_000;
/** The furthest a place on Earth is ahead of UTC. */
const FURTHEST_AHEAD_MS = 14 * 3_600_000;
const DATE_ALONE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Whether a date has come at `asOf`. A date alone names no time zone: against
 * an instant it has come once its day began somewhere, so a balance entered
 * this morning in Tokyo is not a projection in London.
 */
export function hasCome(date: unknown, asOf: string): boolean {
	const instant = instantOf(date);
	if (DATE_ALONE.test(asOf)) return instant < instantOf(asOf) + DAY_MS;
	const ahead = typeof date === 'string' && DATE_ALONE.test(date) ? FURTHEST_AHEAD_MS : 0;
	return instant - ahead <= instantOf(asOf);
}

/** The digits of a timestamp's fraction past the millisecond, as a number of
 *  nanoseconds: `Date.parse` drops them, and two valuations a few microseconds
 *  apart then tie and the one listed last wins whatever its age. */
function beyondMillisecond(asOf: unknown): number {
	const fraction = typeof asOf === 'string' ? /T[\d:]+\.(\d+)/.exec(asOf)?.[1] : undefined;
	return fraction ? Number(fraction.slice(3, 9).padEnd(6, '0')) : 0;
}

/** Whether `a` names an instant at or after `b`, with every digit the format allows. */
function atOrAfter(a: unknown, b: unknown): boolean {
	const ms = instantOf(a) - instantOf(b);
	if (ms !== 0 && !Number.isNaN(ms)) return ms > 0;
	return beyondMillisecond(a) >= beyondMillisecond(b);
}

/**
 * The latest valuation of every holding dated on or before `asOf`, in one pass over the valuations: a
 * lookup per holding filtered the whole list each time, 180 million entries
 * read for a thousand holdings valued daily for six months. On a tie, the one
 * listed last wins, as the stable sort it replaces gave. A later one is a
 * projection (specification section 5.5), not what the holding is worth.
 */
export function latestValuations(doc: AssetNotationDocument, asOf: string): Map<unknown, Entity> {
	const latest = new Map<unknown, Entity>();
	for (const v of entities(doc, 'valuations')) {
		if (!hasCome(v.asOf, asOf)) continue;
		const held = latest.get(v.holdingId);
		if (!held || atOrAfter(v.asOf, held.asOf)) latest.set(v.holdingId, v);
	}
	return latest;
}
