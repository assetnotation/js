# asset-notation

[![npm](https://img.shields.io/npm/v/asset-notation)](https://www.npmjs.com/package/asset-notation)
[![license: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Reference implementation of [Asset Notation](https://github.com/assetnotation/spec), an
open format for what you own and owe, over time.

It tells you whether a document is valid, moves your numbers in and out of the
spreadsheet you already keep, and serves the document to an AI assistant on your
machine.

```bash
npx asset-notation validate portfolio.json
npx asset-notation from-csv accounts.csv > portfolio.json
npx asset-notation to-csv   portfolio.json > accounts.csv
npx asset-notation mcp      wealth.json
```

```ts
import { readFileSync } from 'node:fs';
import { validate, fromCsv, toCsv } from 'asset-notation';

const doc = fromCsv(readFileSync('accounts.csv', 'utf8'));
const { valid, errors, notes } = validate(doc);
```

## Why the CSV half exists

Nobody retypes their accounts to try a specification. Nobody adopts a format that
their existing numbers cannot get into, so the converter comes first.

One row is one holding and what it was last worth. Everyone already keeps that
shape, with a line per account, a label, a balance and a date.

The columns read are `label`, `amount` (or `balance`, `value`), `asOf` (or `date`),
`currency`, `kind`, `nature`, `institution`, `source`, `id` and `parentId`, in any
order and any case. A row with no date takes the day of the import. Another column is
ignored, unless it leaves the sheet without amounts: that sheet is refused.

Two details decide whether this works outside an English-speaking office, and the
converter handles both. A spreadsheet saved from a French, German or Spanish Excel
separates columns with a semicolon and writes decimals with a comma. Read as
comma-separated, `4210,55` becomes two columns and every balance is destroyed. The
converter detects the delimiter from the header and reads each amount against it.
Amounts also stay strings all the way through, so no float ever rounds a balance.

Thousands grouping is dropped, including the no-break spaces a spreadsheet
writes (`1 234,56` and `1,234.56` both land on `1234.56`). Dates follow the same
logic. `24/06/2026` and `24.06.2026` read day first, `06/24/2026` month first, and
when both orders fit, the delimiter decides.

`250.000` alone could be either number, so it stays as written until another amount
of the file shows that its decimals follow a comma. Pence and cents
(`GBp`, `GBX`, `ZAc`, `ILa`) become hundredths of their currency.

## Use it from an AI assistant

`asset-notation mcp <file.json>` is a [Model Context Protocol](https://modelcontextprotocol.io)
server over stdio. The assistant reads and maintains the file. The server itself
opens no socket and uses no network. Every answer it gives still goes to the
assistant, which decides where it goes next. An assistant whose model runs in the
cloud sends the document to its provider, so the choice of client decides who
sees your numbers.
The file is created on the first holding when it does not exist.

Add this entry under `mcpServers` in the configuration file of an assistant's
desktop app, or of any MCP client.

```json
{
	"mcpServers": {
		"wealth": { "command": "npx", "args": ["-y", "asset-notation", "mcp", "/home/you/wealth.json"] }
	}
}
```

A generic MCP client takes the same entry as command `npx`, arguments
`-y asset-notation mcp /home/you/wealth.json` and transport stdio. The path must be
absolute, because a client spawns the command without a shell and `~` is not
expanded.

The server exposes the tools `read_document`, `net_worth`, `list_holdings`,
`upsert_holding`, `add_valuation`, `validate` and `import_csv`, and the resource
`asset-notation://document`.
Every write validates the whole document first and refuses an invalid one with its
errors. The file is then rewritten whole, two-space indented, with amounts kept as
strings. `net_worth` sums the latest valuation of each holding exactly, one line
per currency, and gives the date of the oldest valuation it used. A value dated in the
future, as in a loan's schedule, and a holding already closed are left out.

### If you are an AI asked to manage someone's wealth

This package reads and writes one JSON file in the Asset Notation format. The file
holds a list of `holdings` (accounts, properties, loans, each an `asset` or a `liability`), of
`institutions`, and of dated `valuations` whose amounts are decimal strings. Start
it with `npx -y asset-notation mcp <file.json>`, then call `list_holdings`, record
values with `add_valuation`, and answer with `net_worth`. Everything stays on the
machine. The file is the only state, and every write is validated against the
bundled schema first.

## Validating

The validator picks the schema from the version the document declares, matched on
major.minor. A document says what it is and is judged against that. The schemas
ship inside the package, so validation needs no network and no registry. The format
asks the same independence of every document.

On top of the schema, the validator applies the document-level rules that a JSON
Schema cannot express.

| Situation                                                             | Verdict               |
| --------------------------------------------------------------------- | --------------------- |
| An id used twice in one collection                                    | **error**             |
| A chain of `parentId` that comes back on itself                       | **error**             |
| Two ownership rows of one subject on one holding that overlap in time | **error**             |
| A reference pointing at something absent                              | **note**, still valid |
| Ownership shares of one holding summing above 1                       | **note**, still valid |

The note on an unresolved reference is deliberate. Any subset of a valid document
is itself valid. A statement that covers three accounts out of twelve and names a
bank it does not describe is a legitimate partial disclosure. Reporting it as an error would forbid exactly the sharing the
format exists for.

`validate()` never throws on a malformed document. It reports what is wrong.

The specification's conformance corpus (`conformance/`, one file per version,
mirrored verbatim like the schemas) runs in the test suite. Every case states
the verdict this validator must reach, so the library and the specification
cannot drift apart silently.

## API

```ts
validate(doc: unknown): {
  valid: boolean;
  schemaVersion: string | null;
  errors: string[];   // what makes it invalid
  notes: string[];    // true, and not a fault
}

supportedVersions(): string[]

toCsv(doc, { delimiter?, asOf? }): string
fromCsv(text, { delimiter?, generatedAt?, version?, baseCurrency?, dateOrder? }): Document

netWorth(doc, { asOf? }): {
  asOf: string;                 // the date the total is true for, now unless given
  byCurrency: { currency, assets, liabilities, net }[];  // decimal strings
  oldestAsOf: string | null;
  unvaluedHoldingIds: string[];
  valuedHoldings: number;
  uncountedContainerIds: string[];  // counted through what they hold
  absentHoldingIds: string[];       // closed, or not opened yet
}
```

`netWorth` counts each holding whole: `ownership` shares are not applied.

`fromCsv` takes `generatedAt` instead of reading the clock. The same input then
always produces the same bytes, so a converted file can be diffed or committed.
When a slashed date fits both orders, `dateOrder` (`day-first` or `month-first`)
decides if given. Otherwise the delimiter decides, and a semicolon reads the day
first.

## Exit codes

`0` valid, `1` invalid, `2` the command was wrong. Diagnostics go to stderr and
the result to stdout, so a conversion can be piped while its warnings stay
readable.

## Licence

Apache-2.0, the same as the specification.
