# Changelog

## [0.1.18] - 2026-12-23

### Added

- `netWorth` reports `uncountedContainerIds`: containers with a valuation of
  their own, which the total leaves out because a container counts through its
  leaves (spec section 6). An account of 100 000 EUR holding one unvalued
  position no longer drops out of the total without a word.

### Fixed

- `netWorth`, `list_holdings` and `toCsv` read what is true today. They took the
  latest valuation whatever its date, so a loan of 100 000 whose schedule ends
  on 0 in 2042 was worth nothing today, and a closed holding still counted. A
  valuation dated after `asOf` (now unless given) is a projection and is left
  out, as is a holding outside its `openedAt` and `closedAt`, listed in
  `absentHoldingIds` (spec sections 5.3 and 5.5).
- `fromCsv` no longer reads pence as pounds: `2500,GBp` was 2500 GBP, valid and a
  hundred times too much. `GBp`, `GBX`, `ZAc` and `ILa` are hundredths.
- `250.000` is 250 000 in a file whose other amounts write their decimals with a
  comma. It was read as 250, silently. `1.250.000` is read too.
- A column named `balance`, `value` or `date` is read, as the README says a sheet
  looks. It was dropped without a word, and the row dated today. A sheet left
  with no amounts by a column it does not know is refused.
- `$100` is in the dollar the caller or the document names (`CAD`, `AUD`...).
- A leap second and an offset in hours alone sort where they belong. They read
  as the oldest valuation of all.
- `validate` takes `-0.00` owed as zero, and answers on a value JSON cannot write
  instead of throwing. A file with bare carriage returns is read.
- `require('asset-notation')` resolves where Node can require a module.

- A release publishes a tag and nothing else: `publish` and `mcp-registry` check
  out `refs/tags/<tag>`, so a branch of the same name can no longer pass. The
  gate installs the packed tarball in an empty directory and runs the public
  import, a validation and the command before anything is published. The
  registry check reads the exact entry and retries, and a failing `npm view`
  says why instead of reading as "not published yet".

- A save keeps a document's own keys named like inherited properties.
  `normalize` tested `key in`, which saw `constructor` or `toString` through
  the prototype and never copied the document's own value.
- An attribute named `__proto__` is kept as a property. Assigned with `=`, it
  set the prototype of the merged object and vanished at the next save while
  the update reported success.

## [0.1.17] - 2026-11-15

### Fixed

- The CSV keeps the hierarchy. `toCsv` dropped `parentId`, so an account of
  100 000 EUR holding positions of 60 000 and 40 000 came back as three roots
  and a net worth of 200 000. A `parentId` column is written last, read when
  present, and `mergeCsv` points it at the holding its row landed on. A file
  without the column reads as before.
- `netWorth` adds each amount to its currency in place. It copied the whole
  list for every holding, so a portfolio of 20 000 accounts in one currency
  spent about three seconds in that loop alone.

- `mergeCsv` keeps two rows the sheet gave two ids apart, under the same
  label. The second was matched to the first by its label, and its amount
  became the history of one account: 100 and 200 read as a total of 200.
- `nextId` (and so `upsertHolding` without an id) never mints an id another
  entity already points at. A partial document whose valuation named `h1`
  handed that money to the first holding created after it.

- `mergeCsv` keeps the currency of an existing holding when its `currency`
  cell is empty. The empty cell took the fallback currency, so a USD account
  became EUR and its new valuation with it, with no conversion and no error.
- `mergeCsv` matches a holding by id only when the sheet wrote that id. A row
  with no id and no label put its amount on whatever holding was `h1`, the id
  the reader mints for it; and a real `h1` written in the first row was taken
  for a minted one.
- The MCP server writes a document reached through a symbolic link at the
  link's target. It renamed over the link itself, so the target kept the old
  figures while the tool reported a success.

## [0.1.16] - 2026-11-13

### Added

- `fromCsv` takes a `dateOrder` option, `day-first` or `month-first`, for a
  slashed date both orders could read. Without it the delimiter still decides,
  and a French `03/06/2026` in a comma-separated file read as the 6th of March.

### Fixed

- `upsertHolding` (and the `upsert_holding` tool) changes `attributes` key by
  key, as its contract already said of every field: sending `{ rate: "4" }` to
  a loan holding `{ rate: "3", endDate: "2040-01-01" }` used to drop the end
  date. A key set to `null` is removed; `attributes: null` removes them all.

## [0.1.15] - 2026-11-12

### Fixed

- `netWorth` counts a container through its leaves, as section 6 of the
  specification derives it: an account valued at 100 000 that holds positions
  worth 100 000 used to count 200 000.

## [0.1.14] - 2026-11-09

### Fixed

- `fromCsv` no longer drops a misplaced thousands mark: `1,23.45` used to read
  as `123.45` and pass validation. An amount whose groups are not three digits
  is kept as written, so `validate` refuses it.

## [0.1.13] - 2026-11-08

### Fixed

- `fromCsv` refuses a header that names `asOf` twice, as it already did for the
  other columns: the header is read in lower case and the check looked for
  `asOf`, so the second date column was dropped unseen.
- The latest valuation of a holding compares timestamps past the millisecond:
  two valuations a few microseconds apart no longer tie, so the older one
  listed last no longer replaces the newer one.

## [0.1.12] - 2026-11-07

### Fixed

- `fromCsv` keeps a row that carries an id, a kind or an institution but
  neither a label nor an amount, so a holding `toCsv` exported comes back on
  import. Only a row whose every cell is empty is skipped.

## [0.1.11] - 2026-11-05

### Fixed

- A CSV value that starts with an apostrophe before a formula character
  (`'=Reserve`) keeps it across an export and an import, instead of losing it
  to the escape of the exporter.
  The check strips the leading apostrophes in one pass, so a cell of thousands
  of them no longer overflows the stack.
- The MCP server says a change WAS written when only the directory sync fails,
  so the caller reads the document instead of running the tool twice.
- `sumDecimals` finds the scale in a loop: spread into one call, a large
  portfolio passed too many arguments and the sum threw `RangeError`.
- `netWorth`, `listHoldings` and `toCsv` read the latest valuation of every
  holding in one pass over the valuations, instead of one pass per holding.
- `validate` adds up concurrent ownership shares in one sweep over the dates,
  and groups the rows in place: twenty thousand rows on one holding took over a
  minute and now take a fraction of a second.
- `validate` refuses a version or an id whose `toString` was replaced instead
  of throwing.
- The MCP server declares `upsert_holding` and `import_csv` destructive, since
  both may replace what the document already holds.
- The registry workflow installs a pinned `mcp-publisher` and checks its
  sha256 before running it with the publishing credentials.

## [0.1.10] - 2026-11-03

### Fixed

- `mergeCsv` keeps the nature and kind of an existing holding when the row
  leaves those cells empty: `Emprunt;90000;` under a `nature` column no longer
  turns a debt into an asset.
- The MCP server syncs the directory after renaming the document into place, so
  a power cut cannot bring back the previous file.
- The MCP server writes its temporary file under a random name, created
  exclusively, so a link planted beside the document can no longer be written
  through.
- `validate` finds parent loops in linear time: a long chain of parents no
  longer stalls it, and a long loop names its first eight holdings and its size
  instead of every holding in every message.
- A temporary file the MCP server fails to write whole is removed instead of
  staying beside the document.
- The README no longer says nothing leaves the machine with the MCP server: the
  server uses no network, but the assistant decides where its answers go.
- `fromCsv` reads a file whose headings are quoted (`"label","amount"`) when no
  delimiter is given, instead of refusing it.
- `mergeCsv` keeps a currency a row states as `XXX`; only a row that states none
  takes the holding's or the base currency.
- The command line sets the exit code instead of calling `process.exit()`, so a
  large conversion piped to another program is never cut short.

## [0.1.9] - 2026-11-01

### Added

- `upsertHolding` and the `upsert_holding` tool take `null` for `institution`,
  `parentId` and `instrumentId`, and remove the link.

### Fixed

- `fromCsv` refuses a quote inside an unquoted field or text after a closing
  quote, instead of reading `1"2"3` as the amount 123.
- New ids are minted past an imported one beyond 2^53 instead of looping.
- The ownership note adds up only the shares held at the same time: two owners
  in succession, each with the whole, are no longer reported above 1.

## [0.1.8] - 2026-10-30

### Added

- Version 0.5.0 of the format: its schema and conformance corpus, mirrored
  from the specification. Under 0.5.0 a liability valued below zero is an
  integrity error; a document declaring an earlier version is judged as before.
  The examples and the 0.3.0 and 0.4.0 corpora follow the specification too.

### Changed

- `validate`: a parent cycle and an ownership overlap are errors from 0.4.0 on,
  as the specification states them; a 0.3.0 document carrying either is valid
  again, which is what its own corpus says.

### Fixed

- MCP server: a save keeps the file private. The temporary file is created
  owner-only, and the file it replaces keeps its permissions instead of taking
  the umask's (a `0600` document became readable by other local users).
- MCP server: `add_valuation` refuses a holding id that is not in the document,
  and a debt valued below zero. Both used to be written, and the first one
  vanished from every total.
- `from-csv`: a row valuing a liability below zero (`-90000`) is refused, as
  the specification refuses it from 0.5.0. Subtracted as a negative, it raised
  the net worth instead of lowering it.
- `to-csv`: a text cell starting with `=`, `+`, `-`, `@`, a tab or a carriage
  return is written behind an apostrophe, so a spreadsheet does not run it as a
  formula; `from-csv` takes the apostrophe back off. Amounts are untouched.

## [0.1.7] - 2026-10-24

### Fixed

- `server.json`: the description fits the MCP registry's 100 characters. The
  registry refused 0.1.6 with a 422, so the server entry is not listed yet.
- MCP server: a tool that changes the file refuses to write when another
  process saved the file after this one read it, instead of erasing that
  change. Nothing is written; running the tool again reads the new file.

## [0.1.6] - 2026-10-22

### Fixed

- `to-csv`: the document is validated before it is written. One whose
  `holdings` is not a list used to export a header alone and exit 0; it now
  prints the reasons, writes nothing and exits 1.
- `fromCsv`: a header that names a known column twice is refused, instead of
  reading the first and dropping the second unseen.

- `mergeCsv` (`import_csv`): a row that matches an existing holding no longer
  overwrites the fields its sheet has no column for. Re-importing a debt with
  only `label` and `amount` used to turn it into an asset in EUR.
- `mergeCsv`: a label matches only within the same institution, when both
  sides name one. Two banks with an account called "Savings" stay two holdings.
- `fromCsv`: a row wider than its header is refused with its row number,
  instead of reading `1234,56` under a comma header as `1234`.
- MCP server: a write goes to a file beside the document, then replaces it, so
  a failed write leaves the previous document whole.
- `mergeCsv` (`import_csv`): a row that names no currency, by column or by
  sign, takes the currency of the holding it lands on. A USD account
  re-imported with only `label` and `amount` used to receive a EUR valuation.
- `mergeCsv`: one id given to two different holdings, an id the sheet wrote
  that names another holding, and a label shared by several holdings are
  refused, instead of filing the value on the first match.
- MCP server: `net_worth`, `list_holdings` and every write refuse a stored
  document that does not validate. A malformed `holdings` used to total as
  empty, and the next write replaced it with that emptiness.

## [0.1.5] - 2026-10-20

Never published to npm: everything below ships in 0.1.6.

### Added

- `asset-notation mcp <file.json>`: an MCP server over stdio, so an AI
  assistant on the same machine can read and maintain a document. Tools:
  `read_document`, `net_worth`, `list_holdings`, `upsert_holding`,
  `add_valuation`, `validate`, `import_csv`; one resource,
  `asset-notation://document`. Every write validates the whole document first
  and refuses an invalid one with its errors. Amounts stay strings. A missing
  file is created, at the newest schema version, on the first holding.
- `netWorth(doc)`: assets minus liabilities per currency, from the latest
  valuation of each holding, summed exactly; with the oldest date used and
  the holdings that have no valuation.
- `server.json` and a `mcp-registry` workflow, for the MCP registry.
- Specification 0.4.0: schema `0.4.0` bundled (`from` and `until` on ownership
  rows), examples mirrored, and the specification's conformance corpus
  (`conformance/`) run by the test suite, 101 cases on 0.4.0.
- `validate`: a `parentId` chain that comes back on itself is an error, as
  section 4 of the specification now says; a note in 0.1.4.
- `validate`: two ownership rows of one subject on one holding whose intervals
  overlap are an error (section 5.7).
- `fromCsv` declares `0.4.0` by default, the newest schema bundled.

## [0.1.4] - 2026-10-19

### Fixed

- `fromCsv`: a date written the way a French, German or Spanish spreadsheet
  writes it - `24/06/2026`, `24.06.2026` - reached the document as written,
  where the schema refuses it. It is now read day first; `06/24/2026` month
  first; when both fit, the delimiter decides, as it does for an amount.
- `fromCsv`: a currency column holding a sign (`€`, `$`, `£`) rather than a
  code made the row invalid; the sign is now read as its code.
- `fromCsv`: the version declared by default was a fixed `0.3.0`; it is now
  the newest schema the build ships, as documented.
- CLI: a file that is not JSON, an empty spreadsheet or an unclosed quote
  ended in a stack trace. Each is now one `error` line on stderr and exit
  code 1, as the other diagnostics are.

### Added

- `validate` notes, on a document that stays valid: a chain of `parentId`
  that comes back on itself, and a holding whose ownership shares sum to more
  than 1 (summed exactly, never as floats).
- `supportedVersions()` lists versions in numeric order, oldest first.

## [0.1.3] - 2026-10-18

### Fixed

- `validate`: a `null` (or any non-object) in a collection or in a holding's
  `links` threw instead of answering; it is now left to the schema, which
  reports it as an error.
- `toCsv`: the currency column took the holding's currency while the amount
  is the valuation's, so a holding kept in EUR and valued in USD exported a USD
  figure labelled EUR. The column now carries the currency of the amount.
- `fromCsv`: without a `generatedAt` option, an undated row got an empty
  `asOf` and the document failed validation. The stamp is now read once and
  dates both.
- `fromCsv`: a quoted field holding a line break, which `toCsv` writes, was
  cut into two rows. Records are now read whole, and an unclosed quote is
  refused instead of swallowing the rest of the file.
- `fromCsv`: a header with neither a `label` nor an `amount` column produced an
  empty document that passed validation; it is now refused.
- `fromCsv`: a nature that is neither `asset` nor `liability` was read as an
  asset, so a misspelt debt became an asset. It is now kept as written and
  `validate` refuses it; an empty nature is still an asset.
- `toCsv`: the latest valuation was chosen by text order, which offsets break;
  it is now chosen by instant.

## [0.1.2] - 2026-10-08

### Fixed

- `fromCsv`: an amount exported from a cell formatted as currency -
  `12 345,67 €`, `$1,234.50`, `EUR 1 000` - kept its sign glued to the number,
  so every such row produced an amount the schema refuses. A sign or an ISO code
  at either end of the amount is now read as the row's currency and dropped:
  it fills an empty currency column and wins over `baseCurrency`, which is a
  document default. When it contradicts the row's own currency column, nothing
  is guessed: the raw text stays and `validate` reports it, rather than a
  balance silently changing currency. The yen sign is not read, since the yuan
  writes the same one.

## [0.1.1] - 2026-08-09

### Fixed

- `fromCsv`: an amount grouped with dots and pointed with a comma - `1.234,56`,
  what a German or Spanish spreadsheet writes - was read as `1.23456`, a
  thousandth of the balance, with nothing raised. Which mark is the decimal one
  is now decided by position: the rightmost of the two, always. The 0.1.0 notes
  below already promised this case worked.

### Added

- A publish workflow, so a fix reaches the people who installed the package
  rather than only the people who read the repository. This one sat corrected
  on `main` while npm went on serving the version that divides by a thousand.
  It authenticates by OIDC against a trusted publisher declared on npmjs.com,
  so there is no credential in the repository to rotate, leak or let expire,
  and it publishes a tag rather than a branch.

## [0.1.0] - 2026-08-01

First release. The reference implementation the specification did not have: an
implementer had a JSON Schema, three examples, and nothing else.

### Added

- `validate(doc)`: the declared version chooses the schema, matched on
  major.minor, and two document-level rules ride on top - a duplicate id is an
  error, an unresolved reference is a note and stays valid, because any subset
  of a valid document is a legitimate partial disclosure. Schemas ship inside
  the package, so validation needs no network.
- `fromCsv` / `toCsv`: the bridge to the spreadsheet people already keep. A
  semicolon-separated export with comma decimals - what a French, German or
  Spanish Excel writes - is read correctly, thousands grouping and no-break
  spaces included. Amounts stay strings end to end, so no float rounds a
  balance.
- `asset-notation` on the command line: validate, to-csv, from-csv. Exit 0
  valid, 1 invalid, 2 wrong command.
