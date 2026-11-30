// Exact integer-cent inventory valuation, landed-cost allocation, ASC 330 LCNRV,
// IRS Form 1125-A tie-out, and balanced ERP adjusting journal entry engine.
// 100% math parity with COGSSheet (https://cogssheet.hanzilla.co).

// 2026 IRS IRC §448(c) / §263A small business gross receipts exemption threshold: $32,000,000
export const UNICAP_2026_THRESHOLD_CENTS = 32_000_000 * 100;

export const DEFAULT_CONFIG = {
  entityName: 'Northstar Trail Goods LLC',
  taxYear: 2026,
  periodEnd: '2026-12-31',
  primaryMethod: 'FIFO',
  allocationMethod: 'VALUE',
  directLaborCents: 0,
  section263aCents: 0,
  avgAnnualGrossReceiptsCents: 4_850_000 * 100, // $4.85M — Exempt under $32M 2026 UNICAP threshold
  marginalTaxRatePct: 24,
  slowMovingDaysThreshold: 180,
};

export const METHOD_LABELS = {
  FIFO: 'FIFO (First-In, First-Out)',
  LIFO: 'LIFO (Last-In, First-Out)',
  WAC_MOVING: 'Moving Weighted-Average',
  WAC_PERIODIC: 'Periodic Weighted-Average',
};

export const COSTING_METHODS = ['FIFO', 'LIFO', 'WAC_MOVING', 'WAC_PERIODIC'];

const TYPE_SORT_ORDER = {
  OPENING: 0,
  PURCHASE: 1,
  RETURN: 2,
  SALE: 3,
  SHRINKAGE: 4,
};

export function normalizeCostingMethod(raw) {
  const s = String(raw ?? 'fifo')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  if (s === 'fifo') return 'FIFO';
  if (s === 'lifo') return 'LIFO';
  if (s === 'wac' || s === 'wac-moving' || s === 'moving' || s === 'moving-wac' || s === 'average') {
    return 'WAC_MOVING';
  }
  if (s === 'wac-periodic' || s === 'periodic' || s === 'periodic-wac') {
    return 'WAC_PERIODIC';
  }
  throw new RangeError(
    `Invalid costing method "${raw}". Expected fifo, lifo, wac (wac-moving), or wac-periodic.`,
  );
}

export function normalizeAllocationMethod(raw) {
  const s = String(raw ?? 'value').trim().toLowerCase();
  if (s === 'value' || s === 'cost') return 'VALUE';
  if (s === 'units' || s === 'unit' || s === 'qty' || s === 'quantity') return 'UNITS';
  if (s === 'weight' || s === 'kg') return 'WEIGHT';
  throw new RangeError(
    `Invalid allocation method "${raw}". Expected value, units, or weight.`,
  );
}

export function normalizeErpFormat(raw) {
  const s = String(raw ?? 'qbo').trim().toLowerCase();
  if (s === 'qbo' || s === 'quickbooks') return 'qbo';
  if (s === 'xero') return 'xero';
  if (s === 'netsuite' || s === 'ns') return 'netsuite';
  throw new RangeError(
    `Invalid ERP format "${raw}". Expected qbo, xero, or netsuite.`,
  );
}

export function formatCents(cents, signed = false) {
  const safe = Number.isFinite(cents) ? Math.round(cents) : 0;
  const neg = safe < 0;
  const abs = Math.abs(safe);
  const dollars = (abs / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (neg) return `-$${dollars}`;
  if (signed && safe > 0) return `+$${dollars}`;
  return `$${dollars}`;
}

export function formatNumber(n, decimals = 0) {
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function centsToDollarsString(cents) {
  const safe = Number.isFinite(cents) ? Math.round(cents) : 0;
  return (safe / 100).toFixed(2);
}

/**
 * Exact Largest-Remainder integer-cent allocation.
 * Guarantees sum(allocated) === totalCents with $0.00 rounding drift.
 */
export function allocateIntegerCents(totalCents, weights) {
  const count = weights.length;
  if (count === 0) return [];
  const safeTotal = Math.round(totalCents);
  if (safeTotal === 0) return new Array(count).fill(0);

  const positiveWeights = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const weightSum = positiveWeights.reduce((acc, w) => acc + w, 0);

  // Fallback to equal distribution if all weights are zero
  const effectiveWeights = weightSum > 0 ? positiveWeights : new Array(count).fill(1);
  const effectiveSum = weightSum > 0 ? weightSum : count;

  const sign = safeTotal < 0 ? -1 : 1;
  const absTotal = Math.abs(safeTotal);

  const exact = effectiveWeights.map((w) => (absTotal * w) / effectiveSum);
  const floors = exact.map((v) => Math.floor(v));
  const remainder = absTotal - floors.reduce((acc, v) => acc + v, 0);

  const order = exact
    .map((v, idx) => ({ idx, frac: v - floors[idx] }))
    .sort((a, b) => (b.frac !== a.frac ? b.frac - a.frac : a.idx - b.idx));

  for (let i = 0; i < remainder; i += 1) {
    floors[order[i % count].idx] += 1;
  }

  return floors.map((v) => v * sign);
}

/**
 * Allocate LandedCostPools (freight, tariffs, customs duties, 3PL receiving)
 * onto matching PURCHASE rows (matching shipmentRef, or all PURCHASE rows if
 * pool shipmentRef is "ALL" or blank) by VALUE, UNITS, or WEIGHT.
 */
export function allocateLandedCosts(transactions, pools = [], method = 'VALUE') {
  const normMethod = normalizeAllocationMethod(method);
  const poolAllocByTxId = new Map();
  let totalPoolLandedCents = 0;

  for (const pool of pools) {
    const poolTotal =
      Math.round(pool.freightCents || 0) +
      Math.round(pool.dutyTariffCents || 0) +
      Math.round(pool.otherReceivingCents || 0);
    if (poolTotal === 0) continue;

    const refNorm = (pool.shipmentRef || '').trim().toUpperCase();
    const candidates = transactions.filter((tx) => {
      if (tx.type !== 'PURCHASE' || tx.qty <= 0) return false;
      if (!refNorm || refNorm === 'ALL') return true;
      return (tx.shipmentRef || '').trim().toUpperCase() === refNorm;
    });

    if (candidates.length === 0) continue;

    totalPoolLandedCents += poolTotal;

    const weights = candidates.map((tx) => {
      if (normMethod === 'UNITS') return Math.max(0, tx.qty);
      if (normMethod === 'WEIGHT') {
        const w = tx.unitWeightKg && tx.unitWeightKg > 0 ? tx.unitWeightKg : 1;
        return Math.max(0, tx.qty * w);
      }
      // VALUE (invoice extended cost)
      return Math.max(0, Math.round(tx.qty * Math.max(0, tx.unitCostCents)));
    });

    const shares = allocateIntegerCents(poolTotal, weights);
    candidates.forEach((tx, idx) => {
      poolAllocByTxId.set(tx.id, (poolAllocByTxId.get(tx.id) || 0) + shares[idx]);
    });
  }

  let totalDirectLandedCents = 0;

  const allocated = transactions.map((tx) => {
    const qty = Math.max(0, Number(tx.qty) || 0);
    const unitCost = Math.max(0, Math.round(tx.unitCostCents || 0));
    const directLanded =
      tx.type === 'PURCHASE' || tx.type === 'OPENING'
        ? Math.max(0, Math.round(tx.directLandedCostCents || 0))
        : 0;
    const poolLanded = tx.type === 'PURCHASE' ? poolAllocByTxId.get(tx.id) || 0 : 0;

    if (tx.type === 'PURCHASE') {
      totalDirectLandedCents += directLanded;
    }

    const totalLanded = directLanded + poolLanded;
    const invoiceExtended =
      tx.type === 'OPENING' || tx.type === 'PURCHASE' ? Math.round(qty * unitCost) : 0;
    const totalLotCost = invoiceExtended + totalLanded;
    const effectiveUnit = qty > 0 ? Math.round(totalLotCost / qty) : 0;

    return {
      ...tx,
      qty,
      unitCostCents: unitCost,
      directLandedCostCents: directLanded,
      allocatedPoolLandedCents: poolLanded,
      totalLandedCostCents: totalLanded,
      invoiceExtendedCents: invoiceExtended,
      totalLotCostCents: totalLotCost,
      effectiveUnitCostCents: effectiveUnit,
    };
  });

  return { allocated, totalPoolLandedCents, totalDirectLandedCents };
}

function sortTransactionsChronologically(txs) {
  return [...txs].sort((a, b) => {
    const dateCmp = (a.date || '').localeCompare(b.date || '');
    if (dateCmp !== 0) return dateCmp;
    const typeCmp = (TYPE_SORT_ORDER[a.type] ?? 99) - (TYPE_SORT_ORDER[b.type] ?? 99);
    if (typeCmp !== 0) return typeCmp;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}

function consumeLayers(layers, qtyToConsume, direction) {
  let needed = qtyToConsume;
  let consumedCost = 0;

  while (needed > 0 && layers.length > 0) {
    const idx = direction === 'FIFO' ? 0 : layers.length - 1;
    const layer = layers[idx];
    if (layer.qty <= 0) {
      layers.splice(idx, 1);
      continue;
    }

    const take = Math.min(needed, layer.qty);
    let costForTake;
    if (take === layer.qty) {
      // Exact exhaustion — zero rounding drift
      costForTake = layer.remainingCostCents;
      layer.qty = 0;
      layer.remainingCostCents = 0;
      layers.splice(idx, 1);
    } else {
      costForTake = Math.round((layer.remainingCostCents * take) / layer.qty);
      layer.qty -= take;
      layer.remainingCostCents -= costForTake;
    }

    consumedCost += costForTake;
    needed -= take;
  }

  return { consumedCostCents: consumedCost, deficitQty: needed };
}

function evaluateSkuPerpetual(sku, productName, txs, method) {
  const ordered = sortTransactionsChronologically(txs);

  let openingQty = 0;
  let openingValueCents = 0;
  let purchasedQty = 0;
  let purchasesInvoiceCents = 0;
  let landedCostCents = 0;
  let soldQty = 0;
  let returnedQty = 0;
  let shrinkageQty = 0;
  let netSalesCogsCents = 0;
  let shrinkageCostCents = 0;
  let negativeDeficitQty = 0;

  // State for FIFO / LIFO layers
  const layers = [];

  // State for Moving Weighted-Average pool
  let poolQty = 0;
  let poolCostCents = 0;

  let lastSaleUnitCostCents = 0;
  const movements = [];

  const getCurrentQty = () =>
    method === 'WAC_MOVING'
      ? poolQty
      : layers.reduce((acc, l) => acc + l.qty, 0);

  const getCurrentValue = () =>
    method === 'WAC_MOVING'
      ? poolCostCents
      : layers.reduce((acc, l) => acc + l.remainingCostCents, 0);

  for (const tx of ordered) {
    if (tx.qty <= 0) continue;

    if (tx.type === 'OPENING') {
      openingQty += tx.qty;
      openingValueCents += tx.totalLotCostCents;

      if (method === 'WAC_MOVING') {
        poolQty += tx.qty;
        poolCostCents += tx.totalLotCostCents;
      } else {
        layers.push({
          layerId: tx.id,
          date: tx.date,
          sourceType: 'OPENING',
          originalQty: tx.qty,
          qty: tx.qty,
          remainingCostCents: tx.totalLotCostCents,
        });
      }

      movements.push({
        txId: tx.id,
        date: tx.date,
        sku,
        productName,
        type: tx.type,
        qty: tx.qty,
        layerCostCents: tx.totalLotCostCents,
        unitCostAppliedCents: tx.effectiveUnitCostCents,
        runningQty: getCurrentQty(),
        runningValueCents: getCurrentValue(),
        deficitQty: 0,
      });
    } else if (tx.type === 'PURCHASE') {
      purchasedQty += tx.qty;
      purchasesInvoiceCents += tx.invoiceExtendedCents;
      landedCostCents += tx.totalLandedCostCents;

      if (method === 'WAC_MOVING') {
        poolQty += tx.qty;
        poolCostCents += tx.totalLotCostCents;
      } else {
        layers.push({
          layerId: tx.id,
          date: tx.date,
          sourceType: 'PURCHASE',
          originalQty: tx.qty,
          qty: tx.qty,
          remainingCostCents: tx.totalLotCostCents,
        });
      }

      movements.push({
        txId: tx.id,
        date: tx.date,
        sku,
        productName,
        type: tx.type,
        qty: tx.qty,
        layerCostCents: tx.totalLotCostCents,
        unitCostAppliedCents: tx.effectiveUnitCostCents,
        runningQty: getCurrentQty(),
        runningValueCents: getCurrentValue(),
        deficitQty: 0,
      });
    } else if (tx.type === 'RETURN') {
      // Customer sales return restocked into inventory -> reverses COGS
      returnedQty += tx.qty;
      const fallbackUnit =
        lastSaleUnitCostCents > 0
          ? lastSaleUnitCostCents
          : tx.unitCostCents > 0
            ? tx.unitCostCents
            : getCurrentQty() > 0
              ? Math.round(getCurrentValue() / getCurrentQty())
              : 0;
      const restockCents = Math.round(tx.qty * fallbackUnit);
      netSalesCogsCents -= restockCents;

      if (method === 'WAC_MOVING') {
        poolQty += tx.qty;
        poolCostCents += restockCents;
      } else {
        layers.push({
          layerId: tx.id,
          date: tx.date,
          sourceType: 'RETURN',
          originalQty: tx.qty,
          qty: tx.qty,
          remainingCostCents: restockCents,
        });
      }

      movements.push({
        txId: tx.id,
        date: tx.date,
        sku,
        productName,
        type: tx.type,
        qty: tx.qty,
        layerCostCents: -restockCents,
        unitCostAppliedCents: fallbackUnit,
        runningQty: getCurrentQty(),
        runningValueCents: getCurrentValue(),
        deficitQty: 0,
      });
    } else if (tx.type === 'SALE' || tx.type === 'SHRINKAGE') {
      let consumedCost = 0;
      let deficit = 0;

      if (method === 'WAC_MOVING') {
        if (poolQty <= 0) {
          deficit = tx.qty;
          consumedCost = 0;
        } else if (tx.qty >= poolQty) {
          deficit = tx.qty - poolQty;
          consumedCost = poolCostCents;
          poolQty = 0;
          poolCostCents = 0;
        } else {
          consumedCost = Math.round((poolCostCents * tx.qty) / poolQty);
          poolQty -= tx.qty;
          poolCostCents -= consumedCost;
        }
      } else {
        const res = consumeLayers(layers, tx.qty, method);
        consumedCost = res.consumedCostCents;
        deficit = res.deficitQty;
      }

      negativeDeficitQty += deficit;
      const fulfilledQty = tx.qty - deficit;
      const unitApplied = fulfilledQty > 0 ? Math.round(consumedCost / fulfilledQty) : 0;

      if (tx.type === 'SALE') {
        soldQty += tx.qty;
        netSalesCogsCents += consumedCost;
        if (unitApplied > 0) lastSaleUnitCostCents = unitApplied;
      } else {
        shrinkageQty += tx.qty;
        shrinkageCostCents += consumedCost;
      }

      movements.push({
        txId: tx.id,
        date: tx.date,
        sku,
        productName,
        type: tx.type,
        qty: tx.qty,
        layerCostCents: consumedCost,
        unitCostAppliedCents: unitApplied,
        runningQty: getCurrentQty(),
        runningValueCents: getCurrentValue(),
        deficitQty: deficit,
      });
    }
  }

  const endingQty = getCurrentQty();
  const endingInventoryCents = getCurrentValue();
  const totalOutflowCents = netSalesCogsCents + shrinkageCostCents;
  const goodsAvailableCents =
    openingValueCents + purchasesInvoiceCents + landedCostCents;
  const tieOutVarianceCents =
    goodsAvailableCents - endingInventoryCents - totalOutflowCents;

  const remainingLayers =
    method === 'WAC_MOVING'
      ? endingQty > 0
        ? [
            {
              layerId: `${sku}-WAC-POOL`,
              sku,
              date: ordered[ordered.length - 1]?.date || '',
              sourceType: 'PURCHASE',
              originalQty: openingQty + purchasedQty,
              remainingQty: endingQty,
              unitCostCents: Math.round(endingInventoryCents / endingQty),
              remainingCostCents: endingInventoryCents,
            },
          ]
        : []
      : layers.map((l) => ({
          layerId: l.layerId,
          sku,
          date: l.date,
          sourceType: l.sourceType,
          originalQty: l.originalQty,
          remainingQty: l.qty,
          unitCostCents: l.qty > 0 ? Math.round(l.remainingCostCents / l.qty) : 0,
          remainingCostCents: l.remainingCostCents,
        }));

  return {
    sku,
    productName,
    method,
    openingQty,
    openingValueCents,
    purchasedQty,
    purchasesInvoiceCents,
    landedCostCents,
    soldQty,
    returnedQty,
    shrinkageQty,
    endingQty,
    endingInventoryCents,
    netSalesCogsCents,
    shrinkageCostCents,
    totalOutflowCents,
    endingAvgUnitCostCents:
      endingQty > 0 ? Math.round(endingInventoryCents / endingQty) : 0,
    tieOutVarianceCents,
    negativeDeficitQty,
    remainingLayers,
    movements,
  };
}

function evaluateSkuPeriodicWac(sku, productName, txs) {
  const ordered = sortTransactionsChronologically(txs);

  let openingQty = 0;
  let openingValueCents = 0;
  let purchasedQty = 0;
  let purchasesInvoiceCents = 0;
  let landedCostCents = 0;
  let soldQty = 0;
  let returnedQty = 0;
  let shrinkageQty = 0;

  for (const tx of ordered) {
    if (tx.qty <= 0) continue;
    if (tx.type === 'OPENING') {
      openingQty += tx.qty;
      openingValueCents += tx.totalLotCostCents;
    } else if (tx.type === 'PURCHASE') {
      purchasedQty += tx.qty;
      purchasesInvoiceCents += tx.invoiceExtendedCents;
      landedCostCents += tx.totalLandedCostCents;
    } else if (tx.type === 'SALE') {
      soldQty += tx.qty;
    } else if (tx.type === 'RETURN') {
      returnedQty += tx.qty;
    } else if (tx.type === 'SHRINKAGE') {
      shrinkageQty += tx.qty;
    }
  }

  const totalAvailQty = openingQty + purchasedQty;
  const totalAvailCents =
    openingValueCents + purchasesInvoiceCents + landedCostCents;

  const netSoldQty = Math.max(0, soldQty - returnedQty);
  const totalRemovedQty = netSoldQty + shrinkageQty;
  const negativeDeficitQty = Math.max(0, totalRemovedQty - totalAvailQty);
  const endingQty = Math.max(0, totalAvailQty - totalRemovedQty);

  const endingInventoryCents =
    totalAvailQty > 0 ? Math.round((totalAvailCents * endingQty) / totalAvailQty) : 0;

  const totalOutflowCents = totalAvailCents - endingInventoryCents;
  const [netSalesCogsCents, shrinkageCostCents] =
    netSoldQty + shrinkageQty > 0
      ? allocateIntegerCents(totalOutflowCents, [netSoldQty, shrinkageQty])
      : [0, 0];

  const periodicUnitCost =
    totalAvailQty > 0 ? Math.round(totalAvailCents / totalAvailQty) : 0;

  let runningQty = 0;
  const movements = ordered.map((tx) => {
    if (tx.type === 'OPENING' || tx.type === 'PURCHASE') {
      runningQty += tx.qty;
      return {
        txId: tx.id,
        date: tx.date,
        sku,
        productName,
        type: tx.type,
        qty: tx.qty,
        layerCostCents: tx.totalLotCostCents,
        unitCostAppliedCents: tx.effectiveUnitCostCents,
        runningQty,
        runningValueCents: Math.round(runningQty * periodicUnitCost),
        deficitQty: 0,
      };
    }
    if (tx.type === 'RETURN') {
      runningQty += tx.qty;
      const revCents = Math.round(tx.qty * periodicUnitCost);
      return {
        txId: tx.id,
        date: tx.date,
        sku,
        productName,
        type: tx.type,
        qty: tx.qty,
        layerCostCents: -revCents,
        unitCostAppliedCents: periodicUnitCost,
        runningQty,
        runningValueCents: Math.round(runningQty * periodicUnitCost),
        deficitQty: 0,
      };
    }
    const deficit = Math.max(0, tx.qty - Math.max(0, runningQty));
    runningQty = Math.max(0, runningQty - tx.qty);
    const outCents = Math.round((tx.qty - deficit) * periodicUnitCost);
    return {
      txId: tx.id,
      date: tx.date,
      sku,
      productName,
      type: tx.type,
      qty: tx.qty,
      layerCostCents: outCents,
      unitCostAppliedCents: periodicUnitCost,
      runningQty,
      runningValueCents: Math.round(runningQty * periodicUnitCost),
      deficitQty: deficit,
    };
  });

  const remainingLayers =
    endingQty > 0
      ? [
          {
            layerId: `${sku}-PERIODIC-WAC`,
            sku,
            date: ordered[ordered.length - 1]?.date || '',
            sourceType: 'PURCHASE',
            originalQty: totalAvailQty,
            remainingQty: endingQty,
            unitCostCents: Math.round(endingInventoryCents / endingQty),
            remainingCostCents: endingInventoryCents,
          },
        ]
      : [];

  return {
    sku,
    productName,
    method: 'WAC_PERIODIC',
    openingQty,
    openingValueCents,
    purchasedQty,
    purchasesInvoiceCents,
    landedCostCents,
    soldQty,
    returnedQty,
    shrinkageQty,
    endingQty,
    endingInventoryCents,
    netSalesCogsCents,
    shrinkageCostCents,
    totalOutflowCents,
    endingAvgUnitCostCents:
      endingQty > 0 ? Math.round(endingInventoryCents / endingQty) : 0,
    tieOutVarianceCents: totalAvailCents - endingInventoryCents - totalOutflowCents,
    negativeDeficitQty,
    remainingLayers,
    movements,
  };
}

function buildMethodSummary(method, skuGroups, config) {
  const skuResults = [];

  for (const [sku, group] of skuGroups.entries()) {
    const res =
      method === 'WAC_PERIODIC'
        ? evaluateSkuPeriodicWac(sku, group.productName, group.txs)
        : evaluateSkuPerpetual(sku, group.productName, group.txs, method);
    skuResults.push(res);
  }

  skuResults.sort((a, b) => a.sku.localeCompare(b.sku));

  const beginningInventoryCents = skuResults.reduce(
    (s, r) => s + r.openingValueCents,
    0,
  );
  const purchasesInvoiceCents = skuResults.reduce(
    (s, r) => s + r.purchasesInvoiceCents,
    0,
  );
  const allocatedLandedCostCents = skuResults.reduce(
    (s, r) => s + r.landedCostCents,
    0,
  );
  const directLaborCents = Math.max(0, Math.round(config.directLaborCents || 0));
  const section263aCents = Math.max(0, Math.round(config.section263aCents || 0));

  const goodsAvailableCents =
    beginningInventoryCents +
    purchasesInvoiceCents +
    allocatedLandedCostCents +
    directLaborCents +
    section263aCents;

  const endingInventoryCents = skuResults.reduce(
    (s, r) => s + r.endingInventoryCents,
    0,
  );
  const netSalesCogsCents = skuResults.reduce(
    (s, r) => s + r.netSalesCogsCents,
    0,
  );
  const shrinkageCostCents = skuResults.reduce(
    (s, r) => s + r.shrinkageCostCents,
    0,
  );
  const totalCogsLine8Cents =
    netSalesCogsCents +
    shrinkageCostCents +
    directLaborCents +
    section263aCents;

  const tieOutVarianceCents =
    goodsAvailableCents - endingInventoryCents - totalCogsLine8Cents;

  return {
    method,
    label: METHOD_LABELS[method],
    beginningInventoryCents,
    purchasesInvoiceCents,
    allocatedLandedCostCents,
    directLaborCents,
    section263aCents,
    goodsAvailableCents,
    endingInventoryCents,
    netSalesCogsCents,
    shrinkageCostCents,
    totalCogsLine8Cents,
    tieOutVarianceCents,
    endingUnits: skuResults.reduce((s, r) => s + r.endingQty, 0),
    soldNetUnits: skuResults.reduce((s, r) => s + (r.soldQty - r.returnedQty), 0),
    shrinkageUnits: skuResults.reduce((s, r) => s + r.shrinkageQty, 0),
    skuResults,
  };
}

export function buildForm1125A(primary, config, unicapExempt2026) {
  return [
    {
      lineNumber: 'Line 1',
      label: 'Inventory at beginning of year',
      formula: 'Sum of Jan 1 opening inventory cost layers',
      amountCents: primary.beginningInventoryCents,
      note: 'Must agree with prior-year Form 1125-A Line 7 (or Schedule L ending inventory).',
    },
    {
      lineNumber: 'Line 2',
      label: 'Purchases',
      formula: 'Merchandise invoice cost (net of vendor returns)',
      amountCents: primary.purchasesInvoiceCents,
      note: 'Excludes freight-in, tariffs, and customs duties broken out on Line 5.',
    },
    {
      lineNumber: 'Line 3',
      label: 'Cost of labor',
      formula: 'Direct assembly, kitting, or production wages',
      amountCents: primary.directLaborCents,
      note: 'Do not include officer compensation or G&A payroll.',
    },
    {
      lineNumber: 'Line 4',
      label: 'Additional section 263A costs',
      formula: 'UNICAP indirect overhead capitalized to inventory',
      amountCents: primary.section263aCents,
      note: unicapExempt2026
        ? `Small Business Taxpayer Exempt (${formatCents(
            config.avgAnnualGrossReceiptsCents,
          )} avg receipts <= $32,000,000 2026 IRC §448(c) threshold).`
        : 'Exceeds $32M 2026 §448(c) threshold — attach §263A UNICAP capitalization schedule.',
    },
    {
      lineNumber: 'Line 5',
      label: 'Other costs (Freight-In, Tariffs & Duties)',
      formula: 'Direct PO landed costs + allocated ocean/air/tariff pools',
      amountCents: primary.allocatedLandedCostCents,
      note: `Allocated across SKUs by ${config.allocationMethod} using exact integer-cent largest remainder.`,
    },
    {
      lineNumber: 'Line 6',
      label: 'Total (Goods Available for Sale)',
      formula: 'Line 1 + Line 2 + Line 3 + Line 4 + Line 5',
      amountCents: primary.goodsAvailableCents,
      note: 'Total inventoriable cost pool available during the tax year.',
    },
    {
      lineNumber: 'Line 7',
      label: `Inventory at end of year (${primary.method})`,
      formula: 'Sum of remaining Dec 31 cost layers',
      amountCents: primary.endingInventoryCents,
      note: `Ending stock: ${formatNumber(primary.endingUnits)} units valued under ${primary.label}.`,
    },
    {
      lineNumber: 'Line 8',
      label: 'Cost of goods sold',
      formula: 'Line 6 − Line 7',
      amountCents: primary.totalCogsLine8Cents,
      note: `Tie-out check variance: ${formatCents(primary.tieOutVarianceCents)} (includes ${formatCents(
        primary.shrinkageCostCents,
      )} verified shrinkage).`,
    },
  ];
}

export function buildBalancedJournalEntries(
  primary,
  totalLcnrvWriteDownCents,
  config,
) {
  const lines = [];
  const d = config.periodEnd || `${config.taxYear}-12-31`;

  // JE-01: Capitalize Freight-In, Tariffs & Customs Duties to Inventory Asset Clearing
  if (primary.allocatedLandedCostCents > 0) {
    lines.push({
      entryNo: 'JE-COGS-01',
      date: d,
      accountCode: '1210',
      accountName: 'Freight & Duties Capitalized',
      debitCents: primary.allocatedLandedCostCents,
      creditCents: 0,
      memo: `Capitalize freight-in, tariffs & duties (${config.allocationMethod} allocation)`,
    });
    lines.push({
      entryNo: 'JE-COGS-01',
      date: d,
      accountCode: '5050',
      accountName: 'Freight-In & Customs Clearing',
      debitCents: 0,
      creditCents: primary.allocatedLandedCostCents,
      memo: 'Reclass expensed freight & Section 301 duties to capitalized inventory cost',
    });
  }

  // JE-02: Year-End Inventory Valuation & Form 1125-A COGS Close
  if (primary.endingInventoryCents > 0) {
    lines.push({
      entryNo: 'JE-COGS-02',
      date: d,
      accountCode: '1200',
      accountName: 'Inventory Asset',
      debitCents: primary.endingInventoryCents,
      creditCents: 0,
      memo: `Record Dec 31 ending inventory (${primary.method}) — ${formatNumber(
        primary.endingUnits,
      )} units`,
    });
  }

  const cogsDebit =
    primary.netSalesCogsCents +
    primary.directLaborCents +
    primary.section263aCents;
  if (cogsDebit > 0) {
    lines.push({
      entryNo: 'JE-COGS-02',
      date: d,
      accountCode: '5000',
      accountName: 'Cost of Goods Sold',
      debitCents: cogsDebit,
      creditCents: 0,
      memo: `Recognize ${config.taxYear} Cost of Goods Sold (${primary.method})`,
    });
  } else if (cogsDebit < 0) {
    lines.push({
      entryNo: 'JE-COGS-02',
      date: d,
      accountCode: '5000',
      accountName: 'Cost of Goods Sold',
      debitCents: 0,
      creditCents: Math.abs(cogsDebit),
      memo: `Net COGS credit from returns exceeding sales (${primary.method})`,
    });
  }

  if (primary.shrinkageCostCents > 0) {
    lines.push({
      entryNo: 'JE-COGS-02',
      date: d,
      accountCode: '5150',
      accountName: 'Inventory Shrinkage & Obsolescence',
      debitCents: primary.shrinkageCostCents,
      creditCents: 0,
      memo: `Physical count shrinkage & damaged stock (${formatNumber(
        primary.shrinkageUnits,
      )} units)`,
    });
  }

  if (primary.beginningInventoryCents > 0) {
    lines.push({
      entryNo: 'JE-COGS-02',
      date: d,
      accountCode: '1200',
      accountName: 'Inventory Asset',
      debitCents: 0,
      creditCents: primary.beginningInventoryCents,
      memo: 'Close beginning inventory balance (Form 1125-A Line 1)',
    });
  }

  if (primary.purchasesInvoiceCents > 0) {
    lines.push({
      entryNo: 'JE-COGS-02',
      date: d,
      accountCode: '5010',
      accountName: 'Merchandise Purchases Clearing',
      debitCents: 0,
      creditCents: primary.purchasesInvoiceCents,
      memo: 'Close period merchandise purchases (Form 1125-A Line 2)',
    });
  }

  if (primary.allocatedLandedCostCents > 0) {
    lines.push({
      entryNo: 'JE-COGS-02',
      date: d,
      accountCode: '1210',
      accountName: 'Freight & Duties Capitalized',
      debitCents: 0,
      creditCents: primary.allocatedLandedCostCents,
      memo: 'Absorb capitalized landed costs into ending inventory & COGS',
    });
  }

  if (primary.directLaborCents > 0) {
    lines.push({
      entryNo: 'JE-COGS-02',
      date: d,
      accountCode: '5020',
      accountName: 'Direct Labor Clearing',
      debitCents: 0,
      creditCents: primary.directLaborCents,
      memo: 'Absorb direct labor into Form 1125-A Line 3',
    });
  }

  if (primary.section263aCents > 0) {
    lines.push({
      entryNo: 'JE-COGS-02',
      date: d,
      accountCode: '5030',
      accountName: 'IRC 263A UNICAP Clearing',
      debitCents: 0,
      creditCents: primary.section263aCents,
      memo: 'Absorb Section 263A UNICAP costs (Form 1125-A Line 4)',
    });
  }

  // JE-03: ASC 330 Lower of Cost or Net Realizable Value (LCNRV) Reserve
  if (totalLcnrvWriteDownCents > 0) {
    lines.push({
      entryNo: 'JE-COGS-03',
      date: d,
      accountCode: '5150',
      accountName: 'Inventory Shrinkage & Obsolescence',
      debitCents: totalLcnrvWriteDownCents,
      creditCents: 0,
      memo: 'ASC 330-10-35 LCNRV inventory write-down to Net Realizable Value',
    });
    lines.push({
      entryNo: 'JE-COGS-03',
      date: d,
      accountCode: '1290',
      accountName: 'LCNRV Valuation Reserve',
      debitCents: 0,
      creditCents: totalLcnrvWriteDownCents,
      memo: 'Contra-asset valuation reserve (book-to-tax M-1/M-3 item if not disposed)',
    });
  }

  const totalDebitCents = lines.reduce((s, l) => s + l.debitCents, 0);
  const totalCreditCents = lines.reduce((s, l) => s + l.creditCents, 0);
  const imbalanceCents = totalDebitCents - totalCreditCents;

  return {
    lines,
    totalDebitCents,
    totalCreditCents,
    isBalanced: imbalanceCents === 0,
    imbalanceCents,
  };
}

export function runCogsAudit(
  transactions,
  pools = [],
  nrvInputs = [],
  configOverrides = {},
) {
  const config = {
    ...DEFAULT_CONFIG,
    ...configOverrides,
  };
  config.primaryMethod = normalizeCostingMethod(config.primaryMethod);
  config.allocationMethod = normalizeAllocationMethod(config.allocationMethod);

  const { allocated, totalPoolLandedCents, totalDirectLandedCents } =
    allocateLandedCosts(transactions, pools, config.allocationMethod);

  const skuGroups = new Map();
  for (const tx of allocated) {
    const skuKey = (tx.sku || 'UNASSIGNED').trim().toUpperCase();
    const existing = skuGroups.get(skuKey);
    if (!existing) {
      skuGroups.set(skuKey, {
        productName: tx.productName || skuKey,
        txs: [{ ...tx, sku: skuKey }],
      });
    } else {
      if (!existing.productName && tx.productName) {
        existing.productName = tx.productName;
      }
      existing.txs.push({ ...tx, sku: skuKey });
    }
  }

  const methods = {
    FIFO: buildMethodSummary('FIFO', skuGroups, config),
    LIFO: buildMethodSummary('LIFO', skuGroups, config),
    WAC_MOVING: buildMethodSummary('WAC_MOVING', skuGroups, config),
    WAC_PERIODIC: buildMethodSummary('WAC_PERIODIC', skuGroups, config),
  };

  const primary = methods[config.primaryMethod] || methods.FIFO;

  // LIFO Reserve = FIFO Ending Inventory - LIFO Ending Inventory
  const lifoReserveCents =
    methods.FIFO.endingInventoryCents - methods.LIFO.endingInventoryCents;
  const fifoVsLifoCogsDeltaCents =
    methods.LIFO.totalCogsLine8Cents - methods.FIFO.totalCogsLine8Cents;
  const fifoVsWacCogsDeltaCents =
    methods.WAC_MOVING.totalCogsLine8Cents - methods.FIFO.totalCogsLine8Cents;
  const estimatedLifoTaxSavingsCents = Math.round(
    (fifoVsLifoCogsDeltaCents * (config.marginalTaxRatePct || 0)) / 100,
  );

  // ASC 330 LCNRV & Slow-Moving Inventory Evaluation (evaluated on primary method)
  // Note: Under US GAAP ASC 330-10-35, LCNRV applies to FIFO and Average Cost; LIFO/Retail uses LCM.
  const nrvMap = new Map();
  for (const n of nrvInputs) {
    if (!n || !n.sku) continue;
    nrvMap.set(String(n.sku).trim().toUpperCase(), n);
  }

  const lcnrvRows = primary.skuResults.map((skuRes) => {
    const nrvIn = nrvMap.get(skuRes.sku);
    const sellingPriceCents = nrvIn
      ? Math.max(0, Math.round(nrvIn.sellingPriceCents))
      : Math.round(skuRes.endingAvgUnitCostCents * 2);
    const disposalCostCents = nrvIn
      ? Math.max(0, Math.round(nrvIn.disposalCostCents))
      : 0;
    const nrvUnitCents = Math.max(0, sellingPriceCents - disposalCostCents);
    const nrvTotalCents = nrvUnitCents * skuRes.endingQty;
    const writeDownTotalCents =
      skuRes.endingQty > 0 && skuRes.endingInventoryCents > nrvTotalCents
        ? skuRes.endingInventoryCents - nrvTotalCents
        : 0;
    const writeDownPerUnitCents =
      skuRes.endingQty > 0 && writeDownTotalCents > 0
        ? Math.round(writeDownTotalCents / skuRes.endingQty)
        : 0;
    const daysOnHand = nrvIn ? Math.max(0, Math.round(nrvIn.daysOnHand || 0)) : 0;

    return {
      sku: skuRes.sku,
      productName: skuRes.productName,
      endingQty: skuRes.endingQty,
      costBasisUnitCents: skuRes.endingAvgUnitCostCents,
      costBasisTotalCents: skuRes.endingInventoryCents,
      sellingPriceCents,
      disposalCostCents,
      nrvUnitCents,
      nrvTotalCents,
      writeDownPerUnitCents,
      writeDownTotalCents,
      daysOnHand,
      isWriteDown: writeDownTotalCents > 0,
      isSlowMoving:
        skuRes.endingQty > 0 && daysOnHand >= config.slowMovingDaysThreshold,
    };
  });

  const totalLcnrvWriteDownCents = lcnrvRows.reduce(
    (s, r) => s + r.writeDownTotalCents,
    0,
  );

  // Audit Anomalies Detection
  const anomalies = [];

  // 1. Negative inventory (oversold / sale before PO receipt)
  for (const skuRes of primary.skuResults) {
    for (const m of skuRes.movements) {
      if (m.deficitQty > 0) {
        anomalies.push({
          id: `NEG-${m.txId}`,
          severity: 'CRITICAL',
          code: 'NEGATIVE_INVENTORY',
          sku: skuRes.sku,
          date: m.date,
          txId: m.txId,
          title: `Negative Inventory on ${skuRes.sku} (${m.date})`,
          detail: `${m.type} of ${formatNumber(m.qty)} units exceeded on-hand stock by ${formatNumber(
            m.deficitQty,
          )} units. Check missing PO receipt or backdated invoice date.`,
        });
      }
    }
  }

  // 2. Zero-Cost SKU Errors
  for (const tx of allocated) {
    if (
      (tx.type === 'OPENING' || tx.type === 'PURCHASE') &&
      tx.qty > 0 &&
      tx.totalLotCostCents <= 0
    ) {
      anomalies.push({
        id: `ZERO-${tx.id}`,
        severity: 'CRITICAL',
        code: 'ZERO_COST_SKU',
        sku: tx.sku.trim().toUpperCase(),
        date: tx.date,
        txId: tx.id,
        title: `Zero-Cost ${tx.type} Lot on ${tx.sku.toUpperCase()}`,
        detail: `${formatNumber(tx.qty)} units received on ${tx.date} with $0.00 unit cost and $0.00 landed cost. This understates COGS and distorts gross margin.`,
      });
    }
  }

  // 3. ASC 330 LCNRV Write-Down & Slow-Moving Flags
  for (const row of lcnrvRows) {
    if (row.isWriteDown) {
      anomalies.push({
        id: `LCNRV-${row.sku}`,
        severity: 'WARNING',
        code: 'LCNRV_WRITEDOWN',
        sku: row.sku,
        title: `ASC 330 LCNRV Write-Down on ${row.sku}`,
        detail: `Ending unit cost (${formatCents(
          row.costBasisUnitCents,
        )}) exceeds Net Realizable Value (${formatCents(
          row.nrvUnitCents,
        )}). Reserve ${formatCents(row.writeDownTotalCents)} across ${formatNumber(
          row.endingQty,
        )} units.`,
        impactCents: row.writeDownTotalCents,
      });
    }
    if (row.isSlowMoving) {
      anomalies.push({
        id: `SLOW-${row.sku}`,
        severity: 'WARNING',
        code: 'SLOW_MOVING_STOCK',
        sku: row.sku,
        title: `Slow-Moving Stock Alert on ${row.sku} (${row.daysOnHand} DOH)`,
        detail: `${formatNumber(row.endingQty)} ending units (${formatCents(
          row.costBasisTotalCents,
        )}) exceed the ${config.slowMovingDaysThreshold}-day aging threshold. Review for obsolescence or liquidation pricing.`,
        impactCents: row.costBasisTotalCents,
      });
    }
  }

  // 4. IRC §263A UNICAP 2026 Exemption Check ($32M 3-year average annual gross receipts)
  const unicapExempt2026 =
    (config.avgAnnualGrossReceiptsCents || 0) <= UNICAP_2026_THRESHOLD_CENTS;

  if (!unicapExempt2026 && (config.section263aCents || 0) === 0) {
    anomalies.push({
      id: 'UNICAP-263A-CHECK',
      severity: 'WARNING',
      code: 'UNICAP_263A_REQUIRED',
      sku: 'ENTITY',
      title: 'IRC §263A UNICAP Check Required (> $32M 2026 Threshold)',
      detail: `Average annual gross receipts (${formatCents(
        config.avgAnnualGrossReceiptsCents,
      )}) exceed the $32,000,000 2026 small business exemption threshold, but Form 1125-A Line 4 (§263A costs) is $0.00.`,
    });
  }

  const form1125a = buildForm1125A(primary, config, unicapExempt2026);
  const journalEntries = buildBalancedJournalEntries(
    primary,
    totalLcnrvWriteDownCents,
    config,
  );

  return {
    config,
    allocatedTransactions: allocated,
    totalPoolLandedCents,
    totalDirectLandedCents,
    totalAllLandedCents: totalPoolLandedCents + totalDirectLandedCents,
    methods,
    primary,
    lifoReserveCents,
    fifoVsLifoCogsDeltaCents,
    fifoVsWacCogsDeltaCents,
    estimatedLifoTaxSavingsCents,
    lcnrvRows,
    totalLcnrvWriteDownCents,
    anomalies,
    unicapExempt2026,
    unicapThreshold2026Cents: UNICAP_2026_THRESHOLD_CENTS,
    form1125a,
    journalEntries,
  };
}
