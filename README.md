# fifo-lifo-cogs-1125a-cli

A zero-dependency, 100% offline Node.js CLI & ESM library (`fifo-lifo-cogs-1125a`) for e-commerce operators, controllers, and tax preparers automating **FIFO / LIFO / Moving & Periodic Weighted-Average Inventory Valuation**, **Freight & Tariff Landed-Cost Allocation**, **IRS Form 1125-A Cost of Goods Sold Tie-Out**, **ASC 330 LCNRV Write-Down Screening**, and **Balanced ERP Adjusting Journal Entries** — with **zero SKUs, supplier unit costs, or margin data uploaded to any server**:

1. **Simultaneous 4-Method Valuation & Anomaly Audit Engine (`valuate`):** Computes deterministic integer-cent **FIFO**, **LIFO**, **Moving Weighted-Average**, and **Periodic Weighted-Average** valuations side-by-side from a single transaction ledger CSV/TSV (Shopify, Amazon FBA, QuickBooks, Xero, Cin7, or Excel exports). Allocates ocean/air freight, Section 301 tariffs, customs duties, and 3PL receiving pools across SKUs by **`--allocation value|units|weight`** using exact Largest-Remainder integer-cent math. Guarantees **`Beginning + Net Purchases + Landed Costs − Ending = COGS`** to **`$0.00` tie-out variance**, calculates **LIFO Reserve** & estimated LIFO tax timing delta, and flags **negative inventory**, **zero-cost SKU lots**, **ASC 330 LCNRV write-downs**, and **slow-moving stock** (with `--fail-on-anomaly` CI exit code `2`).
2. **IRS Form 1125-A Tie-Out & 2026 `$32M` IRC §263A Check (`form1125a`):** Produces a line-by-line **IRS Form 1125-A (Lines 1–8)** schedule separating merchandise invoice purchases (Line 2), direct labor (Line 3), IRC §263A UNICAP costs (Line 4), and freight/tariffs/duties (Line 5), plus an automatic **2026 `$32,000,000` IRC §448(c) / §263A small-business gross receipts exemption check** across `--method fifo|lifo|wac|wac-periodic`.
3. **Balanced ERP Adjusting Journal Entry Generator (`je`):** Emits ready-to-import month-end/year-end adjusting journal entries (**`DR === CR` to `$0.00` imbalance**) covering Landed-Cost Capitalization (`JE-COGS-01`), Ending Inventory & Form 1125-A COGS/Shrinkage Close (`JE-COGS-02`), and ASC 330 LCNRV Valuation Reserve (`JE-COGS-03`) in **QuickBooks Online (`--erp qbo`)**, **Xero (`--erp xero`)**, or **NetSuite (`--erp netsuite`)** CSV formats (plus `markdown` and `json`).

> **Prefer an interactive browser-local inventory valuation workbench with drag-and-drop CSV import, live FIFO vs. LIFO vs. WAC charts, lot-by-lot remaining cost-layer explorer, 7-sheet CPA Excel (`.xlsx`) audit workpaper export, and PDF Audit Packets (zero unit-cost data leaves your browser)?** Use **[COGSSheet (`https://cogssheet.hanzilla.co`)](https://cogssheet.hanzilla.co)**.

## Quick Usage

Requires Node.js `>= 18.0.0` (zero runtime dependencies — no `npm install` needed).

```bash
# 1. Simultaneous FIFO vs. LIFO vs. Moving/Periodic WAC valuation + landed-cost allocation + anomaly audit
node bin/cli.mjs valuate samples/inventory-ledger.csv --allocation value
node bin/cli.mjs valuate samples/inventory-ledger.csv --allocation weight --format json
node bin/cli.mjs valuate samples/inventory-ledger.csv --allocation units --format csv -o out/valuation.csv
node bin/cli.mjs valuate samples/inventory-ledger.csv --fail-on-anomaly

# 2. Line-by-line IRS Form 1125-A tie-out + 2026 $32M IRC §263A small-business exemption check
node bin/cli.mjs form1125a samples/inventory-ledger.csv --method fifo
node bin/cli.mjs form1125a samples/inventory-ledger.csv --method lifo --gross-receipts 35000000
node bin/cli.mjs form1125a samples/inventory-ledger.csv --method wac --direct-labor 12500 --format csv

# 3. Balanced ERP adjusting journal entries (DR === CR to $0.00) in QBO, Xero, or NetSuite CSV
node bin/cli.mjs je samples/inventory-ledger.csv --erp qbo -o out/qbo_je.csv
node bin/cli.mjs je samples/inventory-ledger.csv --erp xero --method wac
node bin/cli.mjs je samples/inventory-ledger.csv --erp netsuite --format markdown

# Optional: pass standalone landed-cost pools and ASC 330 NRV files
node bin/cli.mjs valuate samples/inventory-ledger.csv --pools samples/landed-pools.csv --nrv samples/nrv.csv
```

### Sample Terminal Output (`valuate`, `form1125a`, & `je`)

```markdown
# Inventory Valuation & COGS Audit Report (FIFO / LIFO / WAC)

- **Entity:** Northstar Trail Goods LLC | **Tax Year:** 2026 | **Period End:** `2026-12-31`
- **Primary Method:** `FIFO` (FIFO (First-In, First-Out)) | **Landed-Cost Allocation:** `VALUE`
- **SKUs Evaluated:** 4 | **Allocated Landed Costs:** $30,050.00 (Direct: $2,150.00 + Pools: $27,900.00)
- **LIFO Reserve (FIFO − LIFO Ending):** **$12,543.70** | **Est. LIFO Tax Timing Delta (24%):** +$3,010.49
- **ASC 330 LCNRV Reserve:** **$2,219.66** | **2026 IRC §263A ($32M) Status:** EXEMPT

## Side-by-Side Valuation Comparison (Exact $0.00 Tie-Out)

| Method | Beginning Inv | Purchases (Inv) | Landed Costs | Goods Available | Ending Inv | Form 1125-A COGS | Tie-Out Var |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **FIFO (First-In, First-Out)** | $29,582.00 | $121,530.00 | $30,050.00 | $181,162.00 | **$58,995.32** | **$122,166.68** | $0.00 |
| LIFO (Last-In, First-Out) | $29,582.00 | $121,530.00 | $30,050.00 | $181,162.00 | $46,451.62 | $134,710.38 | $0.00 |
| Moving Weighted-Average | $29,582.00 | $121,530.00 | $30,050.00 | $181,162.00 | $54,721.72 | $126,440.28 | $0.00 |
| Periodic Weighted-Average | $29,582.00 | $121,530.00 | $30,050.00 | $181,162.00 | $52,509.72 | $128,652.28 | $0.00 |

## Audit Anomalies & ASC 330 / §263A Flags (2)

| Severity | Code | SKU | Summary | Detail |
| --- | --- | --- | --- | --- |
| **WARNING** | `LCNRV_WRITEDOWN` | `SOLAR-LANTERN-V1` | ASC 330 LCNRV Write-Down on SOLAR-LANTERN-V1 | Ending unit cost ($19.74) exceeds Net Realizable Value ($13.40). Reserve $2,219.66 across 350 units. |
| **WARNING** | `SLOW_MOVING_STOCK` | `SOLAR-LANTERN-V1` | Slow-Moving Stock Alert on SOLAR-LANTERN-V1 (248 DOH) | 350 ending units ($6,909.66) exceed the 180-day aging threshold. Review for obsolescence or liquidation pricing. |
```

```markdown
# IRS Form 1125-A Cost of Goods Sold Tie-Out (2026)

- **Entity:** Northstar Trail Goods LLC | **Period End:** `2026-12-31` | **Valuation Method:** `FIFO` (FIFO (First-In, First-Out))
- **Landed-Cost Allocation:** `VALUE` | **Tie-Out Identity:** `Line 1 + Line 2 + Line 3 + Line 4 + Line 5 − Line 7 = Line 8` | **Variance:** **$0.00**
- **2026 IRC §263A / §448(c) Small-Business Exemption ($32,000,000 threshold):** **EXEMPT** (3-Year Avg Gross Receipts: $4,850,000.00)

| Form 1125-A Line | Description | Amount | Audit / Tie-Out Note |
| --- | --- | ---: | --- |
| Line 1 | Inventory at beginning of year | $29,582.00 | Must agree with prior-year Form 1125-A Line 7 (or Schedule L ending inventory). |
| Line 2 | Purchases | $121,530.00 | Excludes freight-in, tariffs, and customs duties broken out on Line 5. |
| Line 3 | Cost of labor | $0.00 | Do not include officer compensation or G&A payroll. |
| Line 4 | Additional section 263A costs | $0.00 | Small Business Taxpayer Exempt ($4,850,000.00 avg receipts <= $32,000,000 2026 IRC §448(c) threshold). |
| Line 5 | Other costs (Freight-In, Tariffs & Duties) | $30,050.00 | Allocated across SKUs by VALUE using exact integer-cent largest remainder. |
| **Line 6** | **Total (Goods Available for Sale)** | **$181,162.00** | Total inventoriable cost pool available during the tax year. |
| Line 7 | Inventory at end of year (FIFO) | $58,995.32 | Ending stock: 2,122 units valued under FIFO (First-In, First-Out). |
| **Line 8** | **Cost of goods sold** | **$122,166.68** | Tie-out check variance: $0.00 (includes $704.87 verified shrinkage). |
```

```csv
JournalNo,JournalDate,AccountName,Debits,Credits,Description,Name
JE-COGS-01,2026-12-31,1210 Freight & Duties Capitalized,30050.00,,"Capitalize freight-in, tariffs & duties (VALUE allocation)",Northstar Trail Goods LLC
JE-COGS-01,2026-12-31,5050 Freight-In & Customs Clearing,,30050.00,Reclass expensed freight & Section 301 duties to capitalized inventory cost,Northstar Trail Goods LLC
JE-COGS-02,2026-12-31,1200 Inventory Asset,58995.32,,"Record Dec 31 ending inventory (FIFO) — 2,122 units",Northstar Trail Goods LLC
JE-COGS-02,2026-12-31,5000 Cost of Goods Sold,121461.81,,Recognize 2026 Cost of Goods Sold (FIFO),Northstar Trail Goods LLC
JE-COGS-02,2026-12-31,5150 Inventory Shrinkage & Obsolescence,704.87,,Physical count shrinkage & damaged stock (25 units),Northstar Trail Goods LLC
JE-COGS-02,2026-12-31,1200 Inventory Asset,,29582.00,Close beginning inventory balance (Form 1125-A Line 1),Northstar Trail Goods LLC
JE-COGS-02,2026-12-31,5010 Merchandise Purchases Clearing,,121530.00,Close period merchandise purchases (Form 1125-A Line 2),Northstar Trail Goods LLC
JE-COGS-02,2026-12-31,1210 Freight & Duties Capitalized,,30050.00,Absorb capitalized landed costs into ending inventory & COGS,Northstar Trail Goods LLC
JE-COGS-03,2026-12-31,5150 Inventory Shrinkage & Obsolescence,2219.66,,ASC 330-10-35 LCNRV inventory write-down to Net Realizable Value,Northstar Trail Goods LLC
JE-COGS-03,2026-12-31,1290 LCNRV Valuation Reserve,,2219.66,Contra-asset valuation reserve (book-to-tax M-1/M-3 item if not disposed),Northstar Trail Goods LLC
```

## Programmatic Library API

```js
import fs from 'node:fs';
import {
  formatJournalEntriesCsv,
  parseInventoryCsv,
  runCogsAudit,
} from './src/index.mjs';

const parsed = parseInventoryCsv(fs.readFileSync('samples/inventory-ledger.csv', 'utf8'));
const report = runCogsAudit(parsed.rows, parsed.pools, parsed.nrvInputs, {
  entityName: 'Northstar Trail Goods LLC',
  primaryMethod: 'FIFO',
  allocationMethod: 'VALUE',
});

console.log({
  fifoEndingCents: report.methods.FIFO.endingInventoryCents, // 5899532 ($58,995.32)
  fifoCogsCents: report.methods.FIFO.totalCogsLine8Cents,    // 12216668 ($122,166.68)
  lifoReserveCents: report.lifoReserveCents,                 // 1254370 ($12,543.70)
  lcnrvWriteDownCents: report.totalLcnrvWriteDownCents,      // 221966 ($2,219.66)
  tieOutVarianceCents: report.primary.tieOutVarianceCents,   // 0 ($0.00)
  jeBalanced: report.journalEntries.isBalanced,              // true
});

const qboCsv = formatJournalEntriesCsv(report, 'qbo');
```

## Important Non-CPA & Non-Tax-Advice Disclaimer

`fifo-lifo-cogs-1125a-cli` is an **offline mathematical inventory valuation, IRS Form 1125-A tie-out, and ERP close-preparation utility** — it is **not** a CPA firm, tax advisor, legal counsel, or GAAP audit opinion.

- Tax accounting method elections and changes — including electing **LIFO** (IRS Form 970 and the **IRC §472(c) financial-statement conformity requirement**), changing inventory costing methods (IRS Form 3115), **IRC §263A UNICAP** simplified production/resale methods, and book-to-tax M-1/M-3 treatment of ASC 330 LCNRV reserves — must be reviewed and approved by a licensed CPA or tax professional.
- Under US GAAP (`ASC 330-10-35`), **LCNRV** applies to FIFO and Weighted-Average inventory, while LIFO and Retail Inventory Method inventories follow **Lower of Cost or Market (LCM)**.
- Always reconcile generated cost layers, Form 1125-A lines, and adjusting journal entries against your physical year-end inventory count, vendor invoices, customs 7501 entry summaries, and general ledger trial balance before filing or posting.
- All records in `samples/inventory-ledger.csv`, `samples/landed-pools.csv`, and `samples/nrv.csv` are 100% synthetic fictional test data.

## Running Tests

```bash
npm test
# or
node --test
```

## License

MIT — see [LICENSE](LICENSE).
