import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, it } from 'node:test';
import {
  COSTING_METHODS,
  DEFAULT_CONFIG,
  UNICAP_2026_THRESHOLD_CENTS,
  allocateIntegerCents,
  allocateLandedCosts,
  formatForm1125ACsv,
  formatJournalEntriesCsv,
  formatValuationCsv,
  normalizeAllocationMethod,
  normalizeCostingMethod,
  normalizeErpFormat,
  parseInventoryCsv,
  parseLandedPoolsCsv,
  parseNrvCsv,
  runCogsAudit,
} from '../src/index.mjs';

const ROOT_DIR = path.resolve(new URL('..', import.meta.url).pathname);
const CLI_PATH = path.join(ROOT_DIR, 'bin', 'cli.mjs');
const SAMPLE_LEDGER = path.join(ROOT_DIR, 'samples', 'inventory-ledger.csv');
const SAMPLE_POOLS = path.join(ROOT_DIR, 'samples', 'landed-pools.csv');
const SAMPLE_NRV = path.join(ROOT_DIR, 'samples', 'nrv.csv');

function runCliCmd(args) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout ? String(err.stdout) : '',
      stderr: err.stderr ? String(err.stderr) : '',
    };
  }
}

describe('fifo-lifo-cogs-1125a-cli — Integer-Cent Valuation & Form 1125-A Engine', () => {
  it('1. allocateIntegerCents distributes exact integer cents with $0.00 drift', () => {
    const res = allocateIntegerCents(100, [1, 1, 1]);
    assert.deepEqual(res, [34, 33, 33]);
    assert.equal(
      res.reduce((a, b) => a + b, 0),
      100,
    );

    const odd = allocateIntegerCents(10001, [17, 29, 54]);
    assert.equal(
      odd.reduce((a, b) => a + b, 0),
      10001,
    );
  });

  it('2. allocateLandedCosts allocates by VALUE, UNITS, and WEIGHT to the exact cent', () => {
    const txs = [
      {
        id: 'P1',
        date: '2026-02-01',
        sku: 'HEAVY-CHEAP',
        productName: 'Cast Iron Kettle',
        type: 'PURCHASE',
        qty: 100,
        unitCostCents: 1000, // $1,000 extended value
        directLandedCostCents: 0,
        shipmentRef: 'SHIP-1',
        unitWeightKg: 5.0, // 500 kg
      },
      {
        id: 'P2',
        date: '2026-02-01',
        sku: 'LIGHT-PRICEY',
        productName: 'Carbon Watch',
        type: 'PURCHASE',
        qty: 50,
        unitCostCents: 6000, // $3,000 extended value
        directLandedCostCents: 0,
        shipmentRef: 'SHIP-1',
        unitWeightKg: 0.2, // 10 kg
      },
    ];
    const pools = [
      {
        id: 'POOL-1',
        shipmentRef: 'SHIP-1',
        date: '2026-02-01',
        description: 'Ocean + Duty',
        freightCents: 40000, // $400
        dutyTariffCents: 0,
        otherReceivingCents: 0,
      },
    ];

    const byVal = allocateLandedCosts(txs, pools, 'VALUE');
    assert.equal(byVal.allocated[0].allocatedPoolLandedCents, 10000); // 25%
    assert.equal(byVal.allocated[1].allocatedPoolLandedCents, 30000); // 75%

    const byUnits = allocateLandedCosts(txs, pools, 'UNITS');
    assert.equal(
      byUnits.allocated[0].allocatedPoolLandedCents +
        byUnits.allocated[1].allocatedPoolLandedCents,
      40000,
    );
    assert.equal(byUnits.allocated[0].allocatedPoolLandedCents, 26667); // 100/150
    assert.equal(byUnits.allocated[1].allocatedPoolLandedCents, 13333); // 50/150

    const byWeight = allocateLandedCosts(txs, pools, 'WEIGHT');
    assert.equal(
      byWeight.allocated[0].allocatedPoolLandedCents +
        byWeight.allocated[1].allocatedPoolLandedCents,
      40000,
    );
    assert.ok(byWeight.allocated[0].allocatedPoolLandedCents > 39000); // 500/510 kg
  });

  it('3. computes exact FIFO valuation on rising unit costs with $0.00 tie-out', () => {
    const txs = [
      { id: '1', date: '2026-01-01', sku: 'A', productName: 'A', type: 'OPENING', qty: 10, unitCostCents: 1000, directLandedCostCents: 0 },
      { id: '2', date: '2026-03-01', sku: 'A', productName: 'A', type: 'PURCHASE', qty: 10, unitCostCents: 1500, directLandedCostCents: 0 },
      { id: '3', date: '2026-06-01', sku: 'A', productName: 'A', type: 'SALE', qty: 12, unitCostCents: 0, directLandedCostCents: 0 },
    ];
    const rep = runCogsAudit(txs, [], [], { primaryMethod: 'FIFO' });
    // FIFO sells 10 @ $10 + 2 @ $15 = $130.00; Ending = 8 @ $15 = $120.00
    assert.equal(rep.methods.FIFO.totalCogsLine8Cents, 13000);
    assert.equal(rep.methods.FIFO.endingInventoryCents, 12000);
    assert.equal(rep.methods.FIFO.tieOutVarianceCents, 0);
  });

  it('4. computes exact LIFO valuation and positive LIFO Reserve during inflation', () => {
    const txs = [
      { id: '1', date: '2026-01-01', sku: 'A', productName: 'A', type: 'OPENING', qty: 10, unitCostCents: 1000, directLandedCostCents: 0 },
      { id: '2', date: '2026-03-01', sku: 'A', productName: 'A', type: 'PURCHASE', qty: 10, unitCostCents: 1500, directLandedCostCents: 0 },
      { id: '3', date: '2026-06-01', sku: 'A', productName: 'A', type: 'SALE', qty: 12, unitCostCents: 0, directLandedCostCents: 0 },
    ];
    const rep = runCogsAudit(txs, [], [], { primaryMethod: 'LIFO', marginalTaxRatePct: 25 });
    // LIFO sells 10 @ $15 + 2 @ $10 = $170.00; Ending = 8 @ $10 = $80.00
    assert.equal(rep.methods.LIFO.totalCogsLine8Cents, 17000);
    assert.equal(rep.methods.LIFO.endingInventoryCents, 8000);
    assert.equal(rep.methods.LIFO.tieOutVarianceCents, 0);
    assert.equal(rep.lifoReserveCents, 4000);
    assert.equal(rep.fifoVsLifoCogsDeltaCents, 4000);
    assert.equal(rep.estimatedLifoTaxSavingsCents, 1000); // 25% of $40
  });

  it('5. computes exact Moving Weighted-Average across multiple purchases and sales', () => {
    const txs = [
      { id: '1', date: '2026-01-01', sku: 'W', productName: 'W', type: 'OPENING', qty: 10, unitCostCents: 1000, directLandedCostCents: 0 },
      { id: '2', date: '2026-02-01', sku: 'W', productName: 'W', type: 'PURCHASE', qty: 10, unitCostCents: 2000, directLandedCostCents: 0 },
      { id: '3', date: '2026-03-01', sku: 'W', productName: 'W', type: 'SALE', qty: 10, unitCostCents: 0, directLandedCostCents: 0 },
      { id: '4', date: '2026-04-01', sku: 'W', productName: 'W', type: 'PURCHASE', qty: 10, unitCostCents: 2500, directLandedCostCents: 0 },
      { id: '5', date: '2026-05-01', sku: 'W', productName: 'W', type: 'SALE', qty: 5, unitCostCents: 0, directLandedCostCents: 0 },
    ];
    const rep = runCogsAudit(txs, [], [], DEFAULT_CONFIG);
    assert.equal(rep.methods.WAC_MOVING.totalCogsLine8Cents, 25000);
    assert.equal(rep.methods.WAC_MOVING.endingInventoryCents, 30000);
    assert.equal(rep.methods.WAC_MOVING.tieOutVarianceCents, 0);
  });

  it('6. differentiates Periodic Weighted-Average from Moving WAC when purchases follow sales', () => {
    const txs = [
      { id: '1', date: '2026-01-01', sku: 'W', productName: 'W', type: 'OPENING', qty: 10, unitCostCents: 1000, directLandedCostCents: 0 },
      { id: '2', date: '2026-02-01', sku: 'W', productName: 'W', type: 'SALE', qty: 10, unitCostCents: 0, directLandedCostCents: 0 },
      { id: '3', date: '2026-10-01', sku: 'W', productName: 'W', type: 'PURCHASE', qty: 10, unitCostCents: 3000, directLandedCostCents: 0 },
    ];
    const rep = runCogsAudit(txs, [], [], DEFAULT_CONFIG);
    assert.equal(rep.methods.WAC_MOVING.totalCogsLine8Cents, 10000);
    assert.equal(rep.methods.WAC_MOVING.endingInventoryCents, 30000);
    assert.equal(rep.methods.WAC_PERIODIC.totalCogsLine8Cents, 20000);
    assert.equal(rep.methods.WAC_PERIODIC.endingInventoryCents, 20000);
    assert.equal(rep.methods.WAC_PERIODIC.tieOutVarianceCents, 0);
  });

  it('7. handles customer RETURN restocking and preserves $0.00 tie-out across all 4 methods', () => {
    const txs = [
      { id: '1', date: '2026-01-01', sku: 'R', productName: 'R', type: 'OPENING', qty: 20, unitCostCents: 1000, directLandedCostCents: 0 },
      { id: '2', date: '2026-02-01', sku: 'R', productName: 'R', type: 'SALE', qty: 15, unitCostCents: 0, directLandedCostCents: 0 },
      { id: '3', date: '2026-02-15', sku: 'R', productName: 'R', type: 'RETURN', qty: 5, unitCostCents: 0, directLandedCostCents: 0 },
    ];
    const rep = runCogsAudit(txs, [], [], DEFAULT_CONFIG);
    for (const m of COSTING_METHODS) {
      assert.equal(rep.methods[m].endingUnits, 10);
      assert.equal(rep.methods[m].endingInventoryCents, 10000);
      assert.equal(rep.methods[m].totalCogsLine8Cents, 10000);
      assert.equal(rep.methods[m].tieOutVarianceCents, 0);
    }
  });

  it('8. isolates SHRINKAGE cost separately from net sales COGS while tying out to Form 1125-A Line 8', () => {
    const txs = [
      { id: '1', date: '2026-01-01', sku: 'S', productName: 'S', type: 'OPENING', qty: 100, unitCostCents: 1200, directLandedCostCents: 0 },
      { id: '2', date: '2026-06-01', sku: 'S', productName: 'S', type: 'SALE', qty: 60, unitCostCents: 0, directLandedCostCents: 0 },
      { id: '3', date: '2026-12-31', sku: 'S', productName: 'S', type: 'SHRINKAGE', qty: 5, unitCostCents: 0, directLandedCostCents: 0 },
    ];
    const rep = runCogsAudit(txs, [], [], DEFAULT_CONFIG);
    assert.equal(rep.primary.netSalesCogsCents, 72000);
    assert.equal(rep.primary.shrinkageCostCents, 6000);
    assert.equal(rep.primary.totalCogsLine8Cents, 78000);
    assert.equal(rep.primary.endingInventoryCents, 42000);
    assert.equal(rep.primary.tieOutVarianceCents, 0);
  });

  it('9. detects NEGATIVE_INVENTORY anomaly when sales precede PO receipt date', () => {
    const txs = [
      { id: '1', date: '2026-02-01', sku: 'OVERSOLD', productName: 'Oversold Item', type: 'SALE', qty: 15, unitCostCents: 0, directLandedCostCents: 0 },
      { id: '2', date: '2026-03-01', sku: 'OVERSOLD', productName: 'Oversold Item', type: 'PURCHASE', qty: 20, unitCostCents: 1000, directLandedCostCents: 0 },
    ];
    const rep = runCogsAudit(txs, [], [], DEFAULT_CONFIG);
    const negFlags = rep.anomalies.filter((a) => a.code === 'NEGATIVE_INVENTORY');
    assert.equal(negFlags.length, 1);
    assert.equal(negFlags[0].sku, 'OVERSOLD');
    assert.equal(rep.primary.skuResults[0].negativeDeficitQty, 15);
  });

  it('10. detects ZERO_COST_SKU error on $0 purchase lots', () => {
    const txs = [
      { id: '1', date: '2026-01-10', sku: 'FREE-SAMPLE', productName: 'Zero Cost SKU', type: 'PURCHASE', qty: 50, unitCostCents: 0, directLandedCostCents: 0 },
    ];
    const rep = runCogsAudit(txs, [], [], DEFAULT_CONFIG);
    const zeroFlags = rep.anomalies.filter((a) => a.code === 'ZERO_COST_SKU');
    assert.equal(zeroFlags.length, 1);
    assert.equal(zeroFlags[0].sku, 'FREE-SAMPLE');
  });

  it('11. computes ASC 330 LCNRV write-down and Slow-Moving flags accurately', () => {
    const txs = [
      { id: '1', date: '2026-01-01', sku: 'CLEARANCE', productName: 'Old Gadget', type: 'OPENING', qty: 100, unitCostCents: 2000, directLandedCostCents: 0 },
    ];
    const nrv = [
      { sku: 'CLEARANCE', sellingPriceCents: 1600, disposalCostCents: 300, daysOnHand: 220 },
    ];
    const rep = runCogsAudit(txs, [], nrv, DEFAULT_CONFIG);
    assert.equal(rep.totalLcnrvWriteDownCents, 70000); // 100 * ($20 - $13)
    assert.equal(rep.lcnrvRows[0].isWriteDown, true);
    assert.equal(rep.lcnrvRows[0].isSlowMoving, true);
    assert.ok(rep.anomalies.some((a) => a.code === 'LCNRV_WRITEDOWN'));
    assert.ok(rep.anomalies.some((a) => a.code === 'SLOW_MOVING_STOCK'));
  });

  it('12. verifies IRC §263A 2026 $32M small business exemption boundary', () => {
    const parsed = parseInventoryCsv(fs.readFileSync(SAMPLE_LEDGER, 'utf8'));
    const exemptRep = runCogsAudit(parsed.rows, parsed.pools, parsed.nrvInputs, {
      avgAnnualGrossReceiptsCents: UNICAP_2026_THRESHOLD_CENTS,
      section263aCents: 0,
    });
    assert.equal(exemptRep.unicapExempt2026, true);
    assert.equal(
      exemptRep.anomalies.some((a) => a.code === 'UNICAP_263A_REQUIRED'),
      false,
    );

    const nonExemptRep = runCogsAudit(parsed.rows, parsed.pools, parsed.nrvInputs, {
      avgAnnualGrossReceiptsCents: UNICAP_2026_THRESHOLD_CENTS + 100,
      section263aCents: 0,
    });
    assert.equal(nonExemptRep.unicapExempt2026, false);
    assert.equal(
      nonExemptRep.anomalies.some((a) => a.code === 'UNICAP_263A_REQUIRED'),
      true,
    );
  });

  it('13. ties out IRS Form 1125-A Lines 1–8 including Direct Labor & §263A costs to $0.00', () => {
    const parsed = parseInventoryCsv(fs.readFileSync(SAMPLE_LEDGER, 'utf8'));
    const rep = runCogsAudit(parsed.rows, parsed.pools, parsed.nrvInputs, {
      directLaborCents: 1_250_000,
      section263aCents: 420_000,
    });
    const byLine = Object.fromEntries(rep.form1125a.map((l) => [l.lineNumber, l.amountCents]));
    assert.equal(
      byLine['Line 1'] + byLine['Line 2'] + byLine['Line 3'] + byLine['Line 4'] + byLine['Line 5'],
      byLine['Line 6'],
    );
    assert.equal(byLine['Line 6'] - byLine['Line 7'], byLine['Line 8']);
    assert.equal(rep.primary.tieOutVarianceCents, 0);
  });

  it('14. produces perfectly balanced ERP Adjusting Journal Entries (Debit === Credit)', () => {
    const parsed = parseInventoryCsv(fs.readFileSync(SAMPLE_LEDGER, 'utf8'));
    const rep = runCogsAudit(parsed.rows, parsed.pools, parsed.nrvInputs, {
      directLaborCents: 350_000,
      section263aCents: 180_000,
    });
    assert.equal(rep.journalEntries.isBalanced, true);
    assert.equal(rep.journalEntries.imbalanceCents, 0);
    assert.equal(rep.journalEntries.totalDebitCents, rep.journalEntries.totalCreditCents);
    assert.ok(rep.journalEntries.totalDebitCents > 0);
    const codes = new Set(rep.journalEntries.lines.map((l) => l.accountCode));
    for (const expectedCode of ['1200', '5000', '1210', '5150', '1290', '5020', '5030']) {
      assert.ok(codes.has(expectedCode), `Expected account code ${expectedCode}`);
    }
  });

  it('15. sample inventory-ledger.csv matches COGSSheet Northstar 4-SKU dataset to the exact cent', () => {
    const parsed = parseInventoryCsv(fs.readFileSync(SAMPLE_LEDGER, 'utf8'));
    assert.equal(parsed.warnings.length, 0);
    assert.equal(parsed.rows.length, 23);
    assert.equal(parsed.pools.length, 2);
    assert.equal(parsed.nrvInputs.length, 4);

    const rep = runCogsAudit(parsed.rows, parsed.pools, parsed.nrvInputs, DEFAULT_CONFIG);
    assert.equal(rep.primary.skuResults.length, 4);
    assert.equal(rep.totalPoolLandedCents, 2_790_000);
    assert.equal(rep.totalDirectLandedCents, 215_000);
    assert.equal(rep.totalAllLandedCents, 3_005_000);
    assert.equal(rep.methods.FIFO.beginningInventoryCents, 2_958_200);
    assert.equal(rep.methods.FIFO.purchasesInvoiceCents, 12_153_000);
    assert.equal(rep.methods.FIFO.goodsAvailableCents, 18_116_200);
    assert.equal(rep.methods.FIFO.endingInventoryCents, 5_899_532);
    assert.equal(rep.methods.FIFO.totalCogsLine8Cents, 12_216_668);
    assert.equal(rep.methods.LIFO.endingInventoryCents, 4_645_162);
    assert.equal(rep.methods.LIFO.totalCogsLine8Cents, 13_471_038);
    assert.equal(rep.lifoReserveCents, 1_254_370);
    assert.equal(rep.totalLcnrvWriteDownCents, 221_966);
    for (const m of COSTING_METHODS) {
      assert.equal(rep.methods[m].tieOutVarianceCents, 0);
    }
  });

  it('16. processes same-day PURCHASE before same-day SALE (no false negative stock)', () => {
    const txs = [
      { id: 'Z-SALE', date: '2026-04-10', sku: 'SAME-DAY', productName: 'Same Day', type: 'SALE', qty: 5, unitCostCents: 0, directLandedCostCents: 0 },
      { id: 'A-PURCH', date: '2026-04-10', sku: 'SAME-DAY', productName: 'Same Day', type: 'PURCHASE', qty: 5, unitCostCents: 2000, directLandedCostCents: 0 },
    ];
    const rep = runCogsAudit(txs, [], [], DEFAULT_CONFIG);
    assert.equal(
      rep.anomalies.filter((a) => a.code === 'NEGATIVE_INVENTORY').length,
      0,
    );
    assert.equal(rep.primary.totalCogsLine8Cents, 10000);
    assert.equal(rep.primary.endingUnits, 0);
    assert.equal(rep.primary.tieOutVarianceCents, 0);
  });

  it('17. handles partial fractional-cent lot depletion with zero cumulative penny drift', () => {
    const txs = [
      { id: '1', date: '2026-01-01', sku: 'FRAC', productName: 'Fractional Cent Lot', type: 'OPENING', qty: 3, unitCostCents: 0, directLandedCostCents: 100 },
      { id: '2', date: '2026-02-01', sku: 'FRAC', productName: 'Fractional Cent Lot', type: 'SALE', qty: 1, unitCostCents: 0, directLandedCostCents: 0 },
      { id: '3', date: '2026-03-01', sku: 'FRAC', productName: 'Fractional Cent Lot', type: 'SALE', qty: 1, unitCostCents: 0, directLandedCostCents: 0 },
      { id: '4', date: '2026-04-01', sku: 'FRAC', productName: 'Fractional Cent Lot', type: 'SALE', qty: 1, unitCostCents: 0, directLandedCostCents: 0 },
    ];
    const rep = runCogsAudit(txs, [], [], DEFAULT_CONFIG);
    for (const m of COSTING_METHODS) {
      assert.equal(rep.methods[m].totalCogsLine8Cents, 100);
      assert.equal(rep.methods[m].endingInventoryCents, 0);
      assert.equal(rep.methods[m].tieOutVarianceCents, 0);
    }
  });

  it('18. parses standalone landed-pools.csv and nrv.csv identically to embedded ledger metadata', () => {
    const parsedLedger = parseInventoryCsv(fs.readFileSync(SAMPLE_LEDGER, 'utf8'));
    const parsedPools = parseLandedPoolsCsv(fs.readFileSync(SAMPLE_POOLS, 'utf8'));
    const parsedNrv = parseNrvCsv(fs.readFileSync(SAMPLE_NRV, 'utf8'));

    assert.equal(parsedPools.pools.length, 2);
    assert.equal(parsedNrv.nrvInputs.length, 4);

    const repInline = runCogsAudit(
      parsedLedger.rows,
      parsedLedger.pools,
      parsedLedger.nrvInputs,
      DEFAULT_CONFIG,
    );
    const repExternal = runCogsAudit(
      parsedLedger.rows,
      parsedPools.pools,
      parsedNrv.nrvInputs,
      DEFAULT_CONFIG,
    );

    assert.equal(
      repExternal.methods.FIFO.endingInventoryCents,
      repInline.methods.FIFO.endingInventoryCents,
    );
    assert.equal(
      repExternal.totalLcnrvWriteDownCents,
      repInline.totalLcnrvWriteDownCents,
    );
  });

  it('19. formats QBO, Xero, and NetSuite ERP journal entry CSVs with exact headers and $0.00 balance', () => {
    const parsed = parseInventoryCsv(fs.readFileSync(SAMPLE_LEDGER, 'utf8'));
    const rep = runCogsAudit(parsed.rows, parsed.pools, parsed.nrvInputs, DEFAULT_CONFIG);

    const qbo = formatJournalEntriesCsv(rep, 'qbo').trim().split('\n');
    assert.equal(qbo[0], 'JournalNo,JournalDate,AccountName,Debits,Credits,Description,Name');
    assert.equal(qbo.length, rep.journalEntries.lines.length + 1);

    const xero = formatJournalEntriesCsv(rep, 'xero').trim().split('\n');
    assert.equal(xero[0], '*Narration,*Date,Description,*AccountCode,*TaxRate,Amount');
    // Sum of signed Xero amounts must equal 0.00
    const xeroSumCents = xero
      .slice(1)
      .reduce((acc, line) => acc + Math.round(Number(line.split(',').at(-1)) * 100), 0);
    assert.equal(xeroSumCents, 0);

    const ns = formatJournalEntriesCsv(rep, 'netsuite').trim().split('\n');
    assert.equal(ns[0], 'External ID,Date,Subsidiary,Account,Debit,Credit,Memo,Currency');
    assert.ok(ns[1].endsWith(',USD'));

    // Also verify valuation & Form 1125-A CSV formatters emit clean tables
    const valCsv = formatValuationCsv(rep).trim().split('\n');
    assert.equal(valCsv.length, 5); // header + 4 methods
    const f1125Csv = formatForm1125ACsv(rep).trim().split('\n');
    assert.equal(f1125Csv.length, 9); // header + Lines 1..8
  });

  it('20. normalizes CLI method, allocation, and ERP enum arguments and rejects invalid inputs', () => {
    assert.equal(normalizeCostingMethod('fifo'), 'FIFO');
    assert.equal(normalizeCostingMethod('lifo'), 'LIFO');
    assert.equal(normalizeCostingMethod('wac'), 'WAC_MOVING');
    assert.equal(normalizeCostingMethod('wac-periodic'), 'WAC_PERIODIC');
    assert.equal(normalizeAllocationMethod('weight'), 'WEIGHT');
    assert.equal(normalizeErpFormat('netsuite'), 'netsuite');

    assert.throws(() => normalizeCostingMethod('bogus'), RangeError);
    assert.throws(() => normalizeAllocationMethod('volume'), RangeError);
    assert.throws(() => normalizeErpFormat('sap'), RangeError);
  });

  it('21. CLI valuate supports --allocation value|units|weight, json/csv formats, and --fail-on-anomaly exit code 2', () => {
    const valValue = runCliCmd(['valuate', SAMPLE_LEDGER, '--allocation', 'value', '--format', 'json']);
    assert.equal(valValue.status, 0);
    const jsonValue = JSON.parse(valValue.stdout);
    assert.equal(jsonValue.config.allocationMethod, 'VALUE');
    assert.equal(jsonValue.methods.FIFO.tieOutVarianceCents, 0);

    const valWeight = runCliCmd(['valuate', SAMPLE_LEDGER, '--allocation', 'weight', '--format', 'json']);
    assert.equal(valWeight.status, 0);
    const jsonWeight = JSON.parse(valWeight.stdout);
    assert.equal(jsonWeight.config.allocationMethod, 'WEIGHT');
    assert.notEqual(
      jsonWeight.methods.FIFO.endingInventoryCents,
      jsonValue.methods.FIFO.endingInventoryCents,
    );
    assert.equal(jsonWeight.methods.FIFO.tieOutVarianceCents, 0);

    // Sample ledger triggers LCNRV + slow-moving warnings -> --fail-on-anomaly returns exit code 2
    const gated = runCliCmd(['valuate', SAMPLE_LEDGER, '--fail-on-anomaly']);
    assert.equal(gated.status, 2);
    assert.ok(gated.stdout.includes('LCNRV_WRITEDOWN'));

    // Clean ledger with zero anomalies exits 0 even with --fail-on-anomaly
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogs-cli-test-'));
    const cleanPath = path.join(tmpDir, 'clean.csv');
    fs.writeFileSync(
      cleanPath,
      [
        'Date,SKU,ProductName,Type,Qty,UnitCost,LandedCost',
        '2026-01-01,CLEAN-1,Clean Item,OPENING,50,10.00,0.00',
        '2026-06-01,CLEAN-1,Clean Item,SALE,20,0.00,0.00',
      ].join('\n'),
      'utf8',
    );
    const cleanGate = runCliCmd(['valuate', cleanPath, '--fail-on-anomaly']);
    assert.equal(cleanGate.status, 0);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('22. CLI form1125a and je commands execute end-to-end across methods, ERP schemas, and -o file output', () => {
    const f1125 = runCliCmd([
      'form1125a',
      SAMPLE_LEDGER,
      '--method',
      'lifo',
      '--gross-receipts',
      '35000000',
      '--format',
      'json',
    ]);
    assert.equal(f1125.status, 0);
    const f1125Json = JSON.parse(f1125.stdout);
    assert.equal(f1125Json.method, 'LIFO');
    assert.equal(f1125Json.unicapExempt2026, false);
    assert.equal(f1125Json.tieOutVarianceCents, 0);
    assert.equal(f1125Json.form1125a.length, 8);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogs-je-test-'));
    const outFile = path.join(tmpDir, 'netsuite_je.csv');
    const jeRes = runCliCmd([
      'je',
      SAMPLE_LEDGER,
      '--erp',
      'netsuite',
      '--method',
      'wac',
      '-o',
      outFile,
    ]);
    assert.equal(jeRes.status, 0);
    const written = fs.readFileSync(outFile, 'utf8');
    assert.ok(written.startsWith('External ID,Date,Subsidiary,Account,Debit,Credit,Memo,Currency'));
    assert.ok(written.includes('WAC_MOVING'));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
