#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_CONFIG,
  formatForm1125ACsv,
  formatForm1125AMarkdown,
  formatJournalEntriesCsv,
  formatJournalEntriesMarkdown,
  formatValuationCsv,
  formatValuationMarkdown,
  normalizeAllocationMethod,
  normalizeCostingMethod,
  normalizeErpFormat,
  parseInventoryCsv,
  parseLandedPoolsCsv,
  parseNrvCsv,
  runCogsAudit,
} from '../src/index.mjs';

const VERSION = '1.0.0';

function printHelp() {
  console.log(`fifo-lifo-cogs-1125a v${VERSION}
Zero-dependency, 100% offline Node.js CLI for simultaneous FIFO, LIFO, and Moving/Periodic
Weighted-Average inventory valuation, freight/tariff landed-cost allocation, IRS Form 1125-A
tie-out with 2026 $32M IRC §263A exemption check, ASC 330 LCNRV flags, and balanced ERP JEs.

USAGE:
  fifo-lifo-cogs-1125a <command> <ledger.csv> [options]

COMMANDS:
  valuate <ledger.csv>         Simultaneous FIFO vs. LIFO vs. Moving/Periodic WAC valuation,
                               landed-cost allocation, LIFO Reserve, $0.00 tie-out, negative-stock/
                               zero-cost & ASC 330 LCNRV write-down anomaly flags
  form1125a <ledger.csv>       Line-by-line IRS Form 1125-A (Lines 1–8) tie-out summary &
                               2026 $32M IRC §263A small-business exemption check
  je <ledger.csv>              Balanced month-end/year-end ERP adjusting journal entries
                               (DR === CR to $0.00) in QBO, Xero, or NetSuite CSV format

VALUATE OPTIONS:
  --allocation <value|units|weight>  Landed-cost pool allocation basis (default: "value")
  --method <fifo|lifo|wac|wac-periodic> Primary method for SKU/LCNRV/anomalies (default: "fifo")
  --format <markdown|json|csv>       Output format (default: "markdown")
  --fail-on-anomaly                  Exit with code 2 if any audit anomaly is detected (CI gate)
  --tax-rate <pct>                   Marginal tax rate % for LIFO tax timing delta (default: 24)
  --slow-moving-days <days>          Slow-moving aging threshold in days (default: 180)

FORM1125A OPTIONS:
  --method <fifo|lifo|wac|wac-periodic> Costing method for Form 1125-A Line 7/8 (default: "fifo")
  --allocation <value|units|weight>  Landed-cost pool allocation basis (default: "value")
  --gross-receipts <dollars>         3-yr avg annual gross receipts for 2026 $32M §263A check
                                     (default: 4850000)
  --direct-labor <dollars>           Form 1125-A Line 3 direct labor cost in USD (default: 0)
  --section-263a <dollars>           Form 1125-A Line 4 §263A UNICAP cost in USD (default: 0)
  --format <markdown|json|csv>       Output format (default: "markdown")

JE OPTIONS:
  --erp <qbo|xero|netsuite>          Target ERP CSV import schema (default: "qbo")
  --method <fifo|lifo|wac|wac-periodic> Costing method for inventory close JE (default: "fifo")
  --allocation <value|units|weight>  Landed-cost pool allocation basis (default: "value")
  --format <csv|markdown|json>       Output format (default: "csv")

SHARED OPTIONS:
  --pools <pools.csv>                Optional separate landed-cost pools CSV
  --nrv <nrv.csv>                    Optional separate ASC 330 NRV & aging CSV
  --entity <name>                    Legal entity / subsidiary name
                                     (default: "Northstar Trail Goods LLC")
  --tax-year <YYYY>                  Tax year label (default: 2026)
  --period-end <YYYY-MM-DD>          Period end date for JEs & schedules (default: "2026-12-31")
  --direct-labor <dollars>           Form 1125-A Line 3 direct labor in USD (default: 0)
  --section-263a <dollars>           Form 1125-A Line 4 §263A UNICAP costs in USD (default: 0)
  --gross-receipts <dollars>         3-yr avg annual gross receipts in USD (default: 4850000)
  -o, --output <path>                Write output to file instead of stdout
  -h, --help                         Show help
  -v, --version                      Show version

EXAMPLES:
  fifo-lifo-cogs-1125a valuate samples/inventory-ledger.csv --allocation value
  fifo-lifo-cogs-1125a valuate samples/inventory-ledger.csv --allocation weight --format json
  fifo-lifo-cogs-1125a valuate samples/inventory-ledger.csv --fail-on-anomaly
  fifo-lifo-cogs-1125a form1125a samples/inventory-ledger.csv --method lifo --gross-receipts 35000000
  fifo-lifo-cogs-1125a je samples/inventory-ledger.csv --erp qbo -o out/qbo_je.csv
  fifo-lifo-cogs-1125a je samples/inventory-ledger.csv --erp xero --method wac
  fifo-lifo-cogs-1125a je samples/inventory-ledger.csv --erp netsuite --format markdown`);
}

function parseFlags(argv) {
  const flags = {};
  const positionals = [];
  const booleanKeys = new Set(['help', 'version', 'fail-on-anomaly']);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      flags.help = true;
    } else if (token === '-v' || token === '--version') {
      flags.version = true;
    } else if (token === '-o' || token === '--output') {
      flags.output = argv[++i];
    } else if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (booleanKeys.has(key)) {
          if (
            next !== undefined &&
            ['true', 'false', '1', '0', 'yes', 'no'].includes(next.toLowerCase())
          ) {
            flags[key] = ['true', '1', 'yes'].includes(next.toLowerCase());
            i += 1;
          } else {
            flags[key] = true;
          }
        } else if (next === undefined || next.startsWith('-')) {
          flags[key] = true;
        } else {
          flags[key] = next;
          i += 1;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { flags, positionals };
}

function parseDollarsToCentsOption(raw, flagName, defaultCents) {
  if (raw === undefined) return defaultCents;
  const cleaned = String(raw).replace(/[$,\s]/g, '');
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) {
    throw new RangeError(`Invalid --${flagName} "${raw}". Expected a non-negative USD amount.`);
  }
  return Math.round(n * 100);
}

function parseNumberOption(raw, flagName, defaultVal, min = 0) {
  if (raw === undefined) return defaultVal;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) {
    throw new RangeError(`Invalid --${flagName} "${raw}". Expected a number >= ${min}.`);
  }
  return n;
}

function readFileUtf8(filePath, label) {
  if (!filePath || typeof filePath !== 'string') {
    throw new Error(`Missing required ${label} file path.`);
  }
  const resolved = path.resolve(filePath);
  return fs.readFileSync(resolved, 'utf8');
}

function writeOut(content, outputPath) {
  if (outputPath) {
    const resolved = path.resolve(outputPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, content, 'utf8');
  } else {
    process.stdout.write(content);
  }
}

function loadAuditReport(ledgerPath, flags) {
  const parsed = parseInventoryCsv(readFileUtf8(ledgerPath, 'inventory ledger CSV'));
  if (parsed.rows.length === 0) {
    throw new Error(`No valid inventory transactions found in "${ledgerPath}".`);
  }

  let pools = [...parsed.pools];
  if (flags.pools) {
    const extPools = parseLandedPoolsCsv(readFileUtf8(flags.pools, 'landed pools CSV')).pools;
    const byId = new Map(pools.map((p) => [p.id, p]));
    for (const p of extPools) {
      byId.set(p.id, p);
    }
    pools = [...byId.values()];
  }

  const nrvBySku = new Map(parsed.nrvInputs.map((n) => [n.sku, n]));
  if (flags.nrv) {
    const extNrv = parseNrvCsv(readFileUtf8(flags.nrv, 'NRV CSV')).nrvInputs;
    for (const n of extNrv) {
      nrvBySku.set(n.sku, n);
    }
  }

  const taxYear = Math.round(
    parseNumberOption(flags['tax-year'], 'tax-year', DEFAULT_CONFIG.taxYear, 1900),
  );
  const periodEnd = String(flags['period-end'] || `${taxYear}-12-31`);

  const config = {
    entityName: String(flags.entity || DEFAULT_CONFIG.entityName),
    taxYear,
    periodEnd,
    primaryMethod: normalizeCostingMethod(flags.method || 'fifo'),
    allocationMethod: normalizeAllocationMethod(flags.allocation || 'value'),
    directLaborCents: parseDollarsToCentsOption(
      flags['direct-labor'],
      'direct-labor',
      DEFAULT_CONFIG.directLaborCents,
    ),
    section263aCents: parseDollarsToCentsOption(
      flags['section-263a'],
      'section-263a',
      DEFAULT_CONFIG.section263aCents,
    ),
    avgAnnualGrossReceiptsCents: parseDollarsToCentsOption(
      flags['gross-receipts'],
      'gross-receipts',
      DEFAULT_CONFIG.avgAnnualGrossReceiptsCents,
    ),
    marginalTaxRatePct: parseNumberOption(
      flags['tax-rate'],
      'tax-rate',
      DEFAULT_CONFIG.marginalTaxRatePct,
      0,
    ),
    slowMovingDaysThreshold: Math.round(
      parseNumberOption(
        flags['slow-moving-days'],
        'slow-moving-days',
        DEFAULT_CONFIG.slowMovingDaysThreshold,
        1,
      ),
    ),
  };

  return runCogsAudit(parsed.rows, pools, [...nrvBySku.values()], config);
}

export function runCli(argv = process.argv.slice(2)) {
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help' || argv[0] === 'help') {
    printHelp();
    return 0;
  }
  if (argv[0] === '-v' || argv[0] === '--version') {
    console.log(VERSION);
    return 0;
  }

  const command = argv[0].toLowerCase();
  const { flags, positionals } = parseFlags(argv.slice(1));
  if (flags.help) {
    printHelp();
    return 0;
  }

  try {
    if (command === 'valuate') {
      const ledgerPath = positionals[0] || flags.ledger || flags.input;
      if (!ledgerPath) {
        throw new Error(
          'Provide an inventory ledger CSV path. Usage: fifo-lifo-cogs-1125a valuate <ledger.csv>',
        );
      }

      const format = String(flags.format || 'markdown').toLowerCase();
      if (!['markdown', 'json', 'csv'].includes(format)) {
        throw new RangeError(
          `Invalid --format "${format}". Expected "markdown", "json", or "csv".`,
        );
      }

      const report = loadAuditReport(ledgerPath, flags);

      let output;
      if (format === 'json') {
        output = `${JSON.stringify(report, null, 2)}\n`;
      } else if (format === 'csv') {
        output = formatValuationCsv(report);
      } else {
        output = `${formatValuationMarkdown(report)}\n`;
      }

      writeOut(output, flags.output);

      if (flags['fail-on-anomaly'] && report.anomalies.length > 0) {
        return 2;
      }
      return 0;
    }

    if (command === 'form1125a') {
      const ledgerPath = positionals[0] || flags.ledger || flags.input;
      if (!ledgerPath) {
        throw new Error(
          'Provide an inventory ledger CSV path. Usage: fifo-lifo-cogs-1125a form1125a <ledger.csv>',
        );
      }

      const format = String(flags.format || 'markdown').toLowerCase();
      if (!['markdown', 'json', 'csv'].includes(format)) {
        throw new RangeError(
          `Invalid --format "${format}". Expected "markdown", "json", or "csv".`,
        );
      }

      const report = loadAuditReport(ledgerPath, flags);

      let output;
      if (format === 'json') {
        output = `${JSON.stringify(
          {
            entityName: report.config.entityName,
            taxYear: report.config.taxYear,
            periodEnd: report.config.periodEnd,
            method: report.primary.method,
            methodLabel: report.primary.label,
            allocationMethod: report.config.allocationMethod,
            tieOutVarianceCents: report.primary.tieOutVarianceCents,
            unicapExempt2026: report.unicapExempt2026,
            unicapThreshold2026Cents: report.unicapThreshold2026Cents,
            avgAnnualGrossReceiptsCents: report.config.avgAnnualGrossReceiptsCents,
            lifoReserveCents: report.lifoReserveCents,
            form1125a: report.form1125a,
          },
          null,
          2,
        )}\n`;
      } else if (format === 'csv') {
        output = formatForm1125ACsv(report);
      } else {
        output = `${formatForm1125AMarkdown(report)}\n`;
      }

      writeOut(output, flags.output);
      return 0;
    }

    if (command === 'je') {
      const ledgerPath = positionals[0] || flags.ledger || flags.input;
      if (!ledgerPath) {
        throw new Error(
          'Provide an inventory ledger CSV path. Usage: fifo-lifo-cogs-1125a je <ledger.csv> --erp qbo|xero|netsuite',
        );
      }

      const erp = normalizeErpFormat(flags.erp || 'qbo');
      const format = String(flags.format || 'csv').toLowerCase();
      if (!['csv', 'markdown', 'json'].includes(format)) {
        throw new RangeError(
          `Invalid --format "${format}". Expected "csv", "markdown", or "json".`,
        );
      }

      const report = loadAuditReport(ledgerPath, flags);

      let output;
      if (format === 'json') {
        output = `${JSON.stringify(
          {
            erp,
            entityName: report.config.entityName,
            taxYear: report.config.taxYear,
            periodEnd: report.config.periodEnd,
            method: report.primary.method,
            allocationMethod: report.config.allocationMethod,
            ...report.journalEntries,
          },
          null,
          2,
        )}\n`;
      } else if (format === 'markdown') {
        output = `${formatJournalEntriesMarkdown(report, erp)}\n`;
      } else {
        output = formatJournalEntriesCsv(report, erp);
      }

      writeOut(output, flags.output);
      return 0;
    }

    throw new Error(
      `Unknown command "${command}". Run "fifo-lifo-cogs-1125a --help" for usage.`,
    );
  } catch (err) {
    console.error(`Error: ${err.message}`);
    return 1;
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isDirectRun) {
  process.exitCode = runCli();
}
