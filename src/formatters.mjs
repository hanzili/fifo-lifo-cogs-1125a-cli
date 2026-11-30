// Output formatters (Markdown, CSV, and ERP-ready QBO / Xero / NetSuite Journal CSV)
// with exact column parity to COGSSheet (https://cogssheet.hanzilla.co).

import { csvCell } from './csv.mjs';
import {
  COSTING_METHODS,
  centsToDollarsString,
  formatCents,
  formatNumber,
  normalizeErpFormat,
} from './engine.mjs';

export function formatValuationMarkdown(report) {
  const { config, methods, primary } = report;
  const lines = [];

  lines.push('# Inventory Valuation & COGS Audit Report (FIFO / LIFO / WAC)');
  lines.push('');
  lines.push(
    `- **Entity:** ${config.entityName} | **Tax Year:** ${config.taxYear} | **Period End:** \`${config.periodEnd}\``,
  );
  lines.push(
    `- **Primary Method:** \`${primary.method}\` (${primary.label}) | **Landed-Cost Allocation:** \`${config.allocationMethod}\``,
  );
  lines.push(
    `- **SKUs Evaluated:** ${primary.skuResults.length} | **Allocated Landed Costs:** ${formatCents(
      report.totalAllLandedCents,
    )} (Direct: ${formatCents(report.totalDirectLandedCents)} + Pools: ${formatCents(
      report.totalPoolLandedCents,
    )})`,
  );
  lines.push(
    `- **LIFO Reserve (FIFO − LIFO Ending):** **${formatCents(
      report.lifoReserveCents,
    )}** | **Est. LIFO Tax Timing Delta (${config.marginalTaxRatePct}%):** ${formatCents(
      report.estimatedLifoTaxSavingsCents,
      true,
    )}`,
  );
  lines.push(
    `- **ASC 330 LCNRV Reserve:** **${formatCents(
      report.totalLcnrvWriteDownCents,
    )}** | **2026 IRC §263A ($32M) Status:** ${
      report.unicapExempt2026 ? 'EXEMPT' : 'UNICAP REVIEW REQUIRED'
    }`,
  );
  lines.push('');

  lines.push('## Side-by-Side Valuation Comparison (Exact $0.00 Tie-Out)');
  lines.push('');
  lines.push(
    '| Method | Beginning Inv | Purchases (Inv) | Landed Costs | Goods Available | Ending Inv | Form 1125-A COGS | Tie-Out Var |',
  );
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const key of COSTING_METHODS) {
    const m = methods[key];
    const bold = key === primary.method ? '**' : '';
    lines.push(
      `| ${bold}${m.label}${bold} | ${formatCents(m.beginningInventoryCents)} | ${formatCents(
        m.purchasesInvoiceCents,
      )} | ${formatCents(m.allocatedLandedCostCents)} | ${formatCents(
        m.goodsAvailableCents,
      )} | ${bold}${formatCents(m.endingInventoryCents)}${bold} | ${bold}${formatCents(
        m.totalCogsLine8Cents,
      )}${bold} | ${formatCents(m.tieOutVarianceCents)} |`,
    );
  }
  lines.push('');

  lines.push(`## SKU Valuation & ASC 330 LCNRV Summary (${primary.method})`);
  lines.push('');
  lines.push(
    '| SKU | Product | End Qty | Avg Unit Cost | Ending Inv | Net Sales COGS | Shrinkage | NRV / Unit | LCNRV Reserve | Tie-Out |',
  );
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  const lcnrvBySku = new Map(report.lcnrvRows.map((r) => [r.sku, r]));
  for (const r of primary.skuResults) {
    const lcnrv = lcnrvBySku.get(r.sku);
    lines.push(
      `| \`${r.sku}\` | ${r.productName} | ${formatNumber(r.endingQty)} | ${formatCents(
        r.endingAvgUnitCostCents,
      )} | ${formatCents(r.endingInventoryCents)} | ${formatCents(
        r.netSalesCogsCents,
      )} | ${formatCents(r.shrinkageCostCents)} | ${
        lcnrv ? formatCents(lcnrv.nrvUnitCents) : '-'
      } | ${lcnrv ? formatCents(lcnrv.writeDownTotalCents) : '$0.00'} | ${formatCents(
        r.tieOutVarianceCents,
      )} |`,
    );
  }
  lines.push('');

  lines.push(`## Audit Anomalies & ASC 330 / §263A Flags (${report.anomalies.length})`);
  lines.push('');
  if (report.anomalies.length === 0) {
    lines.push('No negative-inventory, zero-cost SKU, LCNRV write-down, slow-moving, or §263A anomalies detected.');
  } else {
    lines.push('| Severity | Code | SKU | Summary | Detail |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const a of report.anomalies) {
      lines.push(`| **${a.severity}** | \`${a.code}\` | \`${a.sku}\` | ${a.title} | ${a.detail} |`);
    }
  }

  return lines.join('\n');
}

export function formatValuationCsv(report) {
  const header = [
    'Method',
    'MethodLabel',
    'BeginningInventory',
    'PurchasesInvoice',
    'AllocatedLandedCosts',
    'DirectLabor',
    'Section263A',
    'GoodsAvailable',
    'EndingInventory',
    'NetSalesCOGS',
    'ShrinkageCost',
    'TotalCogsLine8',
    'TieOutVariance',
    'EndingUnits',
    'SoldNetUnits',
    'ShrinkageUnits',
  ];
  const rows = COSTING_METHODS.map((key) => {
    const m = report.methods[key];
    return [
      m.method,
      m.label,
      centsToDollarsString(m.beginningInventoryCents),
      centsToDollarsString(m.purchasesInvoiceCents),
      centsToDollarsString(m.allocatedLandedCostCents),
      centsToDollarsString(m.directLaborCents),
      centsToDollarsString(m.section263aCents),
      centsToDollarsString(m.goodsAvailableCents),
      centsToDollarsString(m.endingInventoryCents),
      centsToDollarsString(m.netSalesCogsCents),
      centsToDollarsString(m.shrinkageCostCents),
      centsToDollarsString(m.totalCogsLine8Cents),
      centsToDollarsString(m.tieOutVarianceCents),
      m.endingUnits,
      m.soldNetUnits,
      m.shrinkageUnits,
    ];
  });
  return `${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n')}\n`;
}

export function formatForm1125AMarkdown(report) {
  const { config, primary, form1125a } = report;
  const lines = [];

  lines.push(`# IRS Form 1125-A Cost of Goods Sold Tie-Out (${config.taxYear})`);
  lines.push('');
  lines.push(
    `- **Entity:** ${config.entityName} | **Period End:** \`${config.periodEnd}\` | **Valuation Method:** \`${primary.method}\` (${primary.label})`,
  );
  lines.push(
    `- **Landed-Cost Allocation:** \`${config.allocationMethod}\` | **Tie-Out Identity:** \`Line 1 + Line 2 + Line 3 + Line 4 + Line 5 − Line 7 = Line 8\` | **Variance:** **${formatCents(
      primary.tieOutVarianceCents,
    )}**`,
  );
  lines.push(
    `- **2026 IRC §263A / §448(c) Small-Business Exemption ($32,000,000 threshold):** ${
      report.unicapExempt2026 ? '**EXEMPT**' : '**UNICAP REQUIRED**'
    } (3-Year Avg Gross Receipts: ${formatCents(config.avgAnnualGrossReceiptsCents)})`,
  );
  if (primary.method === 'LIFO') {
    lines.push(
      `- **LIFO Conformity & Reserve Notice:** LIFO Reserve = **${formatCents(
        report.lifoReserveCents,
      )}** (IRC §472(c) conformity rule & IRS Form 970 election required).`,
    );
  }
  lines.push('');
  lines.push('| Form 1125-A Line | Description | Amount | Audit / Tie-Out Note |');
  lines.push('| --- | --- | ---: | --- |');
  for (const row of form1125a) {
    const isTotal = row.lineNumber === 'Line 6' || row.lineNumber === 'Line 8';
    const b = isTotal ? '**' : '';
    lines.push(
      `| ${b}${row.lineNumber}${b} | ${b}${row.label}${b} | ${b}${formatCents(
        row.amountCents,
      )}${b} | ${row.note} |`,
    );
  }

  return lines.join('\n');
}

export function formatForm1125ACsv(report) {
  const header = ['LineNumber', 'Description', 'Formula', 'Amount', 'AuditNote'];
  const rows = report.form1125a.map((l) => [
    l.lineNumber,
    l.label,
    l.formula,
    centsToDollarsString(l.amountCents),
    l.note,
  ]);
  return `${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n')}\n`;
}

/**
 * Emits balanced ERP adjusting journal entry CSV with exact column parity
 * to COGSSheet's QuickBooks Online, Xero, and NetSuite exporters.
 */
export function formatJournalEntriesCsv(report, erp = 'qbo') {
  const normErp = normalizeErpFormat(erp);
  const d = report.config.periodEnd || `${report.config.taxYear}-12-31`;

  if (normErp === 'qbo') {
    const header = [
      'JournalNo',
      'JournalDate',
      'AccountName',
      'Debits',
      'Credits',
      'Description',
      'Name',
    ];
    const rows = report.journalEntries.lines.map((l) => [
      l.entryNo,
      l.date,
      `${l.accountCode} ${l.accountName}`,
      l.debitCents > 0 ? centsToDollarsString(l.debitCents) : '',
      l.creditCents > 0 ? centsToDollarsString(l.creditCents) : '',
      l.memo,
      report.config.entityName,
    ]);
    return `${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n')}\n`;
  }

  if (normErp === 'xero') {
    const header = [
      '*Narration',
      '*Date',
      'Description',
      '*AccountCode',
      '*TaxRate',
      'Amount',
    ];
    const rows = report.journalEntries.lines.map((l) => [
      `${l.entryNo} - ${report.config.taxYear} Inventory & COGS Close (${report.primary.method})`,
      l.date,
      l.memo,
      l.accountCode,
      'Tax Exempt (0%)',
      l.debitCents > 0
        ? centsToDollarsString(l.debitCents)
        : centsToDollarsString(-l.creditCents),
    ]);
    return `${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n')}\n`;
  }

  // NetSuite Journal Entry CSV Import format
  const header = [
    'External ID',
    'Date',
    'Subsidiary',
    'Account',
    'Debit',
    'Credit',
    'Memo',
    'Currency',
  ];
  const rows = report.journalEntries.lines.map((l) => [
    `${l.entryNo}-${d}`,
    l.date,
    report.config.entityName,
    `${l.accountCode} ${l.accountName}`,
    l.debitCents > 0 ? centsToDollarsString(l.debitCents) : '',
    l.creditCents > 0 ? centsToDollarsString(l.creditCents) : '',
    l.memo,
    'USD',
  ]);
  return `${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n')}\n`;
}

export function formatJournalEntriesMarkdown(report, erp = 'qbo') {
  const normErp = normalizeErpFormat(erp);
  const { config, primary, journalEntries } = report;
  const lines = [];

  lines.push(`# Balanced ERP Adjusting Journal Entries (${normErp.toUpperCase()})`);
  lines.push('');
  lines.push(
    `- **Entity:** ${config.entityName} | **Period End:** \`${config.periodEnd}\` | **Method:** \`${primary.method}\``,
  );
  lines.push(
    `- **Balance Check:** Total Debits **${formatCents(
      journalEntries.totalDebitCents,
    )}** === Total Credits **${formatCents(
      journalEntries.totalCreditCents,
    )}** | **Imbalance:** **${formatCents(journalEntries.imbalanceCents)}** (${
      journalEntries.isBalanced ? 'BALANCED' : 'OUT OF BALANCE'
    })`,
  );
  lines.push('');
  lines.push('| Entry No | Date | Account | Debit | Credit | Memo |');
  lines.push('| --- | --- | --- | ---: | ---: | --- |');
  for (const l of journalEntries.lines) {
    lines.push(
      `| \`${l.entryNo}\` | ${l.date} | \`${l.accountCode}\` ${l.accountName} | ${
        l.debitCents > 0 ? formatCents(l.debitCents) : ''
      } | ${l.creditCents > 0 ? formatCents(l.creditCents) : ''} | ${l.memo} |`,
    );
  }
  lines.push(
    `| **TOTAL** | ${config.periodEnd} | **Imbalance: ${formatCents(
      journalEntries.imbalanceCents,
    )}** | **${formatCents(journalEntries.totalDebitCents)}** | **${formatCents(
      journalEntries.totalCreditCents,
    )}** | Ready for ${normErp.toUpperCase()} import |`,
  );

  return lines.join('\n');
}
