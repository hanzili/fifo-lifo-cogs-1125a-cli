// Zero-dependency CSV/TSV parser for inventory transaction ledgers,
// freight/tariff landed-cost pools, and ASC 330 NRV / aging tables.

export function parseDelimitedLine(line, delimiter = ',') {
  const result = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function csvCell(value) {
  const s = String(value ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function parseMoneyToCents(raw) {
  if (raw === undefined || raw === null) return 0;
  const cleaned = String(raw).replace(/[$,\s]/g, '').trim();
  if (!cleaned) return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function normalizeDate(raw) {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (mdy) {
    const yyyy = mdy[3].length === 2 ? `20${mdy[3]}` : mdy[3];
    const mm = mdy[1].padStart(2, '0');
    const dd = mdy[2].padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }
  return s || '2026-12-31';
}

function normalizeType(raw) {
  const up = String(raw || '').trim().toUpperCase();
  if (up === 'LANDED_POOL' || up === 'POOL' || up === 'FREIGHT_POOL' || up === 'LANDED_COST_POOL') {
    return 'LANDED_POOL';
  }
  if (up.includes('OPEN') || up.includes('BEG')) return 'OPENING';
  if (up.includes('PURCH') || up.includes('PO') || up.includes('RECEIPT') || up.includes('BUY')) {
    return 'PURCHASE';
  }
  if (up.includes('RET') || up.includes('RESTOCK')) return 'RETURN';
  if (
    up.includes('SHRINK') ||
    up.includes('DAMAG') ||
    up.includes('LOSS') ||
    up.includes('WRITE') ||
    up.includes('SPOIL')
  ) {
    return 'SHRINKAGE';
  }
  return 'SALE';
}

function detectDelimiter(firstLine) {
  const tabCount = firstLine.split('\t').length;
  const commaCount = firstLine.split(',').length;
  return tabCount > commaCount ? '\t' : ',';
}

function splitNonEmptyLines(text) {
  return String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0 && !l.trim().startsWith('#'));
}

function normalizeHeader(h) {
  return String(h || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function findColumn(headers, exactCandidates, partialCandidates = []) {
  for (const c of exactCandidates) {
    const idx = headers.findIndex((h) => h === c);
    if (idx !== -1) return idx;
  }
  for (const c of [...exactCandidates, ...partialCandidates]) {
    const idx = headers.findIndex((h) => h.includes(c));
    if (idx !== -1) return idx;
  }
  return -1;
}

/**
 * Parses CSV or TSV inventory transaction ledger 100% offline.
 * Supports flexible column names from Shopify, Amazon FBA, QuickBooks, Xero, Cin7, and Excel.
 * Also supports optional embedded `LANDED_POOL` rows and optional per-SKU ASC 330 NRV columns
 * (`SellingPrice`, `DisposalCost`, `DaysOnHand`) for single-file workflows.
 */
export function parseInventoryCsv(text) {
  const rawLines = splitNonEmptyLines(text);
  if (rawLines.length < 2) {
    return {
      rows: [],
      pools: [],
      nrvInputs: [],
      warnings: ['File must include a header row and at least one transaction row.'],
    };
  }

  const firstLine = rawLines[0];
  const delimiter = detectDelimiter(firstLine);
  const headers = parseDelimitedLine(firstLine, delimiter).map(normalizeHeader);

  const idCol = findColumn(headers, ['id', 'tx_id', 'transaction_id']);
  const dateCol = findColumn(headers, ['date', 'tx_date', 'po_date', 'order_date']);
  const skuCol = findColumn(headers, ['sku', 'item_code', 'product_sku', 'part_number', 'asin']);
  const nameCol = findColumn(headers, ['product_name', 'productname', 'description', 'item_name', 'title', 'name']);
  const typeCol = findColumn(headers, ['type', 'tx_type', 'event', 'movement', 'transaction']);
  const qtyCol = findColumn(headers, ['qty', 'quantity', 'units', 'count']);
  const costCol = findColumn(headers, ['unit_cost', 'unitcost', 'invoice_cost', 'cost', 'unit_price']);
  const landedCol = findColumn(headers, ['landed_cost', 'landedcost', 'direct_landed', 'landed', 'freight', 'duty', 'tariff', 'shipping']);
  const freightCol = findColumn(headers, ['freight_cost', 'freight_usd', 'ocean_freight']);
  const dutyCol = findColumn(headers, ['duty_tariff', 'tariff_cost', 'duty_cost', 'customs_duty']);
  const otherCol = findColumn(headers, ['other_receiving', 'receiving_cost', 'other_landed']);
  const shipCol = findColumn(headers, ['shipment_ref', 'shipmentref', 'shipment', 'container', 'pool', 'bol']);
  const weightCol = findColumn(headers, ['unit_weight_kg', 'unitweightkg', 'weight_kg', 'weight', 'kg']);
  const sellingCol = findColumn(headers, ['selling_price', 'sellingprice', 'est_selling_price', 'nrv_selling_price']);
  const disposalCol = findColumn(headers, ['disposal_cost', 'disposalcost', 'selling_fee', 'fba_fee']);
  const dohCol = findColumn(headers, ['days_on_hand', 'daysonhand', 'doh', 'aging_days']);
  const notesCol = findColumn(headers, ['notes', 'note', 'memo', 'reference', 'po_number']);

  const warnings = [];
  if (skuCol === -1 || qtyCol === -1) {
    warnings.push(
      "Required columns 'SKU' and 'Qty' were not clearly matched — verify CSV headers (Date, SKU, ProductName, Type, Qty, UnitCost, LandedCost, ShipmentRef, UnitWeightKg).",
    );
  }

  const rows = [];
  const pools = [];
  const nrvMap = new Map();

  for (let i = 1; i < rawLines.length; i += 1) {
    const cols = parseDelimitedLine(rawLines[i], delimiter);
    const rawType = typeCol >= 0 ? cols[typeCol] : undefined;
    const normType = rawType !== undefined && rawType !== '' ? normalizeType(rawType) : null;

    if (normType === 'LANDED_POOL') {
      const poolId =
        (idCol >= 0 && cols[idCol]) ||
        (skuCol >= 0 && cols[skuCol]) ||
        `POOL-${String(pools.length + 1).padStart(2, '0')}`;
      const shipmentRef = (shipCol >= 0 ? cols[shipCol] : '').trim().toUpperCase() || 'ALL';
      const freightCents =
        freightCol >= 0
          ? parseMoneyToCents(cols[freightCol])
          : landedCol >= 0
            ? parseMoneyToCents(cols[landedCol])
            : 0;
      const dutyTariffCents = dutyCol >= 0 ? parseMoneyToCents(cols[dutyCol]) : 0;
      const otherReceivingCents = otherCol >= 0 ? parseMoneyToCents(cols[otherCol]) : 0;
      const totalCents = freightCents + dutyTariffCents + otherReceivingCents;

      if (totalCents !== 0) {
        pools.push({
          id: poolId.trim(),
          shipmentRef,
          date: normalizeDate(dateCol >= 0 ? cols[dateCol] : cols[0]),
          description: (nameCol >= 0 ? cols[nameCol] : '') || (notesCol >= 0 ? cols[notesCol] : '') || poolId,
          freightCents,
          dutyTariffCents,
          otherReceivingCents,
        });
      }
      continue;
    }

    const sku = (skuCol >= 0 ? cols[skuCol] : cols[1] || '').trim().toUpperCase();
    const qtyRaw = Number(
      String(qtyCol >= 0 ? cols[qtyCol] : cols[4] || '0').replace(/[,\s]/g, ''),
    );
    if (!sku || !Number.isFinite(qtyRaw) || qtyRaw === 0) continue;

    const qty = Math.abs(qtyRaw);
    const type = normType || (qtyRaw < 0 ? 'SALE' : 'PURCHASE');
    const unitCostCents = costCol >= 0 ? parseMoneyToCents(cols[costCol]) : 0;
    const directLandedCostCents = landedCol >= 0 ? parseMoneyToCents(cols[landedCol]) : 0;
    const unitWeightKg =
      weightCol >= 0 ? Math.max(0, Number(cols[weightCol]) || 0) : 1;
    const txId =
      (idCol >= 0 && cols[idCol] ? cols[idCol].trim() : '') ||
      `CSV-${String(i).padStart(4, '0')}`;

    rows.push({
      id: txId,
      date: normalizeDate(dateCol >= 0 ? cols[dateCol] : cols[0]),
      sku,
      productName: (nameCol >= 0 ? cols[nameCol] : sku) || sku,
      type,
      qty,
      unitCostCents,
      directLandedCostCents,
      shipmentRef:
        shipCol >= 0 && cols[shipCol] ? cols[shipCol].trim().toUpperCase() : undefined,
      unitWeightKg: unitWeightKg > 0 ? unitWeightKg : 1,
      notes: notesCol >= 0 ? cols[notesCol] : undefined,
    });

    // Optional inline ASC 330 NRV metadata per SKU
    const rawSelling = sellingCol >= 0 ? String(cols[sellingCol] || '').trim() : '';
    const rawDisposal = disposalCol >= 0 ? String(cols[disposalCol] || '').trim() : '';
    const rawDoh = dohCol >= 0 ? String(cols[dohCol] || '').trim() : '';
    if (rawSelling !== '' || rawDisposal !== '' || rawDoh !== '') {
      const prev = nrvMap.get(sku) || {
        sku,
        sellingPriceCents: 0,
        disposalCostCents: 0,
        daysOnHand: 0,
      };
      if (rawSelling !== '') prev.sellingPriceCents = parseMoneyToCents(rawSelling);
      if (rawDisposal !== '') prev.disposalCostCents = parseMoneyToCents(rawDisposal);
      if (rawDoh !== '') prev.daysOnHand = Math.max(0, Math.round(Number(rawDoh) || 0));
      nrvMap.set(sku, prev);
    }
  }

  return {
    rows,
    pools,
    nrvInputs: [...nrvMap.values()],
    warnings,
  };
}

/**
 * Parses a standalone landed-cost pools CSV (ShipmentRef, Freight, DutyTariff, OtherReceiving).
 */
export function parseLandedPoolsCsv(text) {
  const rawLines = splitNonEmptyLines(text);
  if (rawLines.length < 2) {
    return { pools: [], warnings: ['Landed pools CSV must have a header and at least one row.'] };
  }

  const delimiter = detectDelimiter(rawLines[0]);
  const headers = parseDelimitedLine(rawLines[0], delimiter).map(normalizeHeader);

  const idCol = findColumn(headers, ['id', 'pool_id']);
  const shipCol = findColumn(headers, ['shipment_ref', 'shipmentref', 'shipment', 'container', 'bol']);
  const dateCol = findColumn(headers, ['date', 'pool_date', 'ship_date']);
  const descCol = findColumn(headers, ['description', 'memo', 'notes', 'name']);
  const freightCol = findColumn(headers, ['freight', 'freight_cost', 'ocean_freight', 'amount', 'total']);
  const dutyCol = findColumn(headers, ['duty_tariff', 'dutytariff', 'duty', 'tariff', 'customs']);
  const otherCol = findColumn(headers, ['other_receiving', 'otherreceiving', 'receiving', 'other', 'drayage']);

  const pools = [];
  for (let i = 1; i < rawLines.length; i += 1) {
    const cols = parseDelimitedLine(rawLines[i], delimiter);
    const freightCents = freightCol >= 0 ? parseMoneyToCents(cols[freightCol]) : 0;
    const dutyTariffCents = dutyCol >= 0 ? parseMoneyToCents(cols[dutyCol]) : 0;
    const otherReceivingCents = otherCol >= 0 ? parseMoneyToCents(cols[otherCol]) : 0;
    if (freightCents + dutyTariffCents + otherReceivingCents === 0) continue;

    pools.push({
      id: (idCol >= 0 && cols[idCol] ? cols[idCol].trim() : '') || `POOL-${String(i).padStart(2, '0')}`,
      shipmentRef: (shipCol >= 0 ? cols[shipCol] : '').trim().toUpperCase() || 'ALL',
      date: normalizeDate(dateCol >= 0 ? cols[dateCol] : ''),
      description: (descCol >= 0 ? cols[descCol] : '') || `Pool ${i}`,
      freightCents,
      dutyTariffCents,
      otherReceivingCents,
    });
  }

  return { pools, warnings: [] };
}

/**
 * Parses a standalone ASC 330 NRV & aging CSV (SKU, SellingPrice, DisposalCost, DaysOnHand).
 */
export function parseNrvCsv(text) {
  const rawLines = splitNonEmptyLines(text);
  if (rawLines.length < 2) {
    return { nrvInputs: [], warnings: ['NRV CSV must have a header and at least one row.'] };
  }

  const delimiter = detectDelimiter(rawLines[0]);
  const headers = parseDelimitedLine(rawLines[0], delimiter).map(normalizeHeader);

  const skuCol = findColumn(headers, ['sku', 'item_code', 'product_sku']);
  const sellingCol = findColumn(headers, ['selling_price', 'sellingprice', 'price', 'est_selling_price']);
  const disposalCol = findColumn(headers, ['disposal_cost', 'disposalcost', 'selling_fee', 'disposal', 'fee']);
  const dohCol = findColumn(headers, ['days_on_hand', 'daysonhand', 'doh', 'aging_days']);

  const nrvInputs = [];
  for (let i = 1; i < rawLines.length; i += 1) {
    const cols = parseDelimitedLine(rawLines[i], delimiter);
    const sku = (skuCol >= 0 ? cols[skuCol] : cols[0] || '').trim().toUpperCase();
    if (!sku) continue;
    nrvInputs.push({
      sku,
      sellingPriceCents: sellingCol >= 0 ? parseMoneyToCents(cols[sellingCol]) : 0,
      disposalCostCents: disposalCol >= 0 ? parseMoneyToCents(cols[disposalCol]) : 0,
      daysOnHand: dohCol >= 0 ? Math.max(0, Math.round(Number(cols[dohCol]) || 0)) : 0,
    });
  }

  return { nrvInputs, warnings: [] };
}
