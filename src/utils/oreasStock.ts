import { OreasStockEntry, SampleShipmentAR, QaQcSample } from '../types';

export interface OreasStockSummaryItem {
  code: string;
  totalReceived: number;
  totalAdjustments: number;
  totalUsed: number;
  currentStock: number;
  status: 'normal' | 'low' | 'out_of_stock';
  entries: OreasStockEntry[];
  usages: {
    arId: string;
    arCode: string;
    drillHoleCode: string;
    shipmentDate: string;
    quantityUsed: number;
    sampleCode?: string;
    userName?: string;
    notes?: string;
  }[];
}

/**
 * Extracts the OREAS product name (e.g. "250c", "626") from a QA/QC sample item.
 */
export function getSampleOreasProduct(sample: Partial<QaQcSample>): string {
  if (sample.oreasProduct && sample.oreasProduct.trim()) {
    return sample.oreasProduct.trim();
  }
  return (sample.notes || '').trim();
}

/**
 * Returns true if the stock record is an inventory adjustment (physical count).
 */
export function isAdjustmentEntry(entry: Partial<OreasStockEntry>): boolean {
  return entry.entryType === 'adjustment';
}

/**
 * Builds an inventory adjustment entry whose delta equals (countedQuantity - currentCalculatedBalance)
 * for the specified product code, preserving all historical entries, usages, and drill holes.
 */
export function createInventoryAdjustmentEntry(params: {
  code: string;
  countedQuantity: number;
  entries: OreasStockEntry[];
  ars: SampleShipmentAR[];
  date?: string;
  lotOrNotes?: string;
  createdById?: string;
  createdByName?: string;
  now?: Date;
}): OreasStockEntry {
  const trimmedCode = (params.code || '').trim();
  if (!trimmedCode) {
    throw new Error('Informe o código do produto OREAS.');
  }
  if (!Number.isFinite(params.countedQuantity) || params.countedQuantity < 0) {
    throw new Error('A contagem física deve ser um número maior ou igual a zero.');
  }

  const now = params.now || new Date();
  const isoTimestamp = now.toISOString();
  const { availableStock: previousBalance } = getAvailableStockForCode(
    trimmedCode,
    params.entries,
    params.ars
  );
  const delta = params.countedQuantity - previousBalance;
  const noteText = (params.lotOrNotes || '').trim();
  const defaultNote = `Ajuste de inventário (contagem física: ${params.countedQuantity} un; saldo anterior: ${previousBalance} un)`;

  return {
    id: `os_adj_${now.getTime()}_${Math.random().toString(36).substring(2, 6)}`,
    code: trimmedCode,
    quantity: delta,
    entryType: 'adjustment',
    countedQuantity: params.countedQuantity,
    previousBalance,
    date: params.date || isoTimestamp.split('T')[0],
    adjustedAt: isoTimestamp,
    lotOrNotes: noteText ? `${noteText} — ${defaultNote}` : defaultNote,
    createdById: params.createdById,
    createdByName: params.createdByName,
    createdAt: isoTimestamp,
  };
}

/**
 * Deduplicates OREAS samples within a single AR by normalized sample code so
 * repeating the same sample code never deducts stock more than once.
 * Only samples with a chosen OREAS product are eligible for stock deduction.
 */
function getDeduplicatedOreasSamplesForStock(samples: QaQcSample[]): QaQcSample[] {
  const bySampleCode = new Map<string, QaQcSample>();
  const withoutCode: QaQcSample[] = [];

  for (const sample of samples) {
    const type = (sample.type || '').trim().toUpperCase();
    if (type !== 'OREAS') continue;

    const product = getSampleOreasProduct(sample);
    if (!product) continue;

    const normCode = (sample.code || '').trim().toUpperCase();
    if (!normCode) {
      withoutCode.push(sample);
      continue;
    }

    if (!bySampleCode.has(normCode)) {
      bySampleCode.set(normCode, sample);
    }
  }

  return [...bySampleCode.values(), ...withoutCode];
}

/**
 * Calculates current stock balances and usages for all OREAS product codes
 */
export function calculateOreasBalances(
  entries: OreasStockEntry[],
  ars: SampleShipmentAR[]
): OreasStockSummaryItem[] {
  const codeMap = new Map<string, OreasStockSummaryItem>();

  // 1. Process all stock entries and inventory adjustments
  entries.forEach((entry) => {
    const key = (entry.code || '').trim().toUpperCase();
    if (!key) return;

    if (!codeMap.has(key)) {
      codeMap.set(key, {
        code: (entry.code || '').trim(),
        totalReceived: 0,
        totalAdjustments: 0,
        totalUsed: 0,
        currentStock: 0,
        status: 'normal',
        entries: [],
        usages: [],
      });
    }

    const item = codeMap.get(key)!;
    const qty = Number.isFinite(entry.quantity) ? entry.quantity : 0;
    if (isAdjustmentEntry(entry)) {
      item.totalAdjustments += qty;
    } else {
      item.totalReceived += Math.max(0, qty);
    }
    item.entries.push(entry);
  });

  // 2. Process usages across all active ARs
  ars.forEach((ar) => {
    if (!ar.qaqcSamples) return;

    const oreasSamples = getDeduplicatedOreasSamplesForStock(ar.qaqcSamples);
    oreasSamples.forEach((sample) => {
      const product = getSampleOreasProduct(sample);
      const key = product.toUpperCase();
      if (!key) return;

      if (!codeMap.has(key)) {
        codeMap.set(key, {
          code: product,
          totalReceived: 0,
          totalAdjustments: 0,
          totalUsed: 0,
          currentStock: 0,
          status: 'normal',
          entries: [],
          usages: [],
        });
      }

      const item = codeMap.get(key)!;
      const qtyUsed = sample.quantity !== undefined && sample.quantity !== null && sample.quantity > 0
        ? sample.quantity
        : 1;

      item.totalUsed += qtyUsed;
      item.usages.push({
        arId: ar.id,
        arCode: ar.arCode,
        drillHoleCode: ar.drillHoleCode,
        shipmentDate: ar.shipmentDate,
        quantityUsed: qtyUsed,
        sampleCode: sample.code,
        userName: ar.createdByName || 'Usuário Não Registrado',
        notes: sample.notes,
      });
    });
  });

  // 3. Compute final currentStock and status
  const result: OreasStockSummaryItem[] = [];

  codeMap.forEach((item) => {
    // Only include items that have registered stock entries in the stock control module
    if (item.entries.length === 0) return;

    item.currentStock = item.totalReceived + item.totalAdjustments - item.totalUsed;

    if (item.currentStock <= 0) {
      item.status = 'out_of_stock';
    } else if (item.currentStock <= 5) {
      item.status = 'low';
    } else {
      item.status = 'normal';
    }

    // Sort entries by timestamp/date descending (most recent first)
    item.entries.sort(
      (a, b) =>
        new Date(b.adjustedAt || b.createdAt || b.date).getTime() -
        new Date(a.adjustedAt || a.createdAt || a.date).getTime()
    );
    // Sort usages by date descending
    item.usages.sort((a, b) => new Date(b.shipmentDate).getTime() - new Date(a.shipmentDate).getTime());

    result.push(item);
  });

  // Sort by code alphabetically
  result.sort((a, b) => a.code.localeCompare(b.code));

  return result;
}

/**
 * Helper to get available stock for a specific OREAS product code,
 * optionally excluding the usage from a specific AR being edited.
 */
export function getAvailableStockForCode(
  productCode: string,
  entries: OreasStockEntry[],
  ars: SampleShipmentAR[],
  currentArIdToExclude?: string
): { totalReceived: number; totalAdjustments: number; totalUsed: number; availableStock: number } {
  const normProduct = (productCode || '').trim().toUpperCase();
  if (!normProduct) return { totalReceived: 0, totalAdjustments: 0, totalUsed: 0, availableStock: 0 };

  let totalReceived = 0;
  let totalAdjustments = 0;
  for (const e of entries) {
    if ((e.code || '').trim().toUpperCase() !== normProduct) continue;
    const qty = Number.isFinite(e.quantity) ? e.quantity : 0;
    if (isAdjustmentEntry(e)) {
      totalAdjustments += qty;
    } else {
      totalReceived += Math.max(0, qty);
    }
  }

  const totalUsed = ars
    .filter((ar) => !currentArIdToExclude || ar.id !== currentArIdToExclude)
    .reduce((sum, ar) => {
      if (!ar.qaqcSamples) return sum;
      const arUsed = getDeduplicatedOreasSamplesForStock(ar.qaqcSamples)
        .filter((s) => getSampleOreasProduct(s).toUpperCase() === normProduct)
        .reduce((qtySum, s) => qtySum + (s.quantity && s.quantity > 0 ? s.quantity : 1), 0);
      return sum + arUsed;
    }, 0);

  return {
    totalReceived,
    totalAdjustments,
    totalUsed,
    availableStock: totalReceived + totalAdjustments - totalUsed,
  };
}
