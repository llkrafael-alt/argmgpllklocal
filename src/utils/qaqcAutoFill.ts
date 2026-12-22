import { QaQcSample, SampleRange } from '../types';
import { parseSampleCodeDetails } from './calculator';

/**
 * Posições do ciclo de 175 amostras para inserção automática de padrões QA/QC.
 * Fórmula: num3 = sampleNumber % 1000 (000 => 1000).
 * - Se num3 === 1 (final 001): BLK
 * - Se num3 % 5 !== 0: não é padrão
 * - Caso contrário: position = ((num3 - 1) % 175) + 1
 */
export const QAQC_AUTO_POSITIONS = {
  OREAS: [5, 35, 65, 95, 125, 155],
  BLK: [20, 50, 80, 110, 140, 170],
  DUP: [45, 90, 135, 175],
} as const;

const OREAS_POSITION_SET = new Set<number>(QAQC_AUTO_POSITIONS.OREAS);
const BLK_POSITION_SET = new Set<number>(QAQC_AUTO_POSITIONS.BLK);
const DUP_POSITION_SET = new Set<number>(QAQC_AUTO_POSITIONS.DUP);

const MAX_AUTO_RANGE_SPAN = 50000;

export type AutoQaqcType = 'OREAS' | 'BLK' | 'DUP';

/**
 * Classifica o número de uma amostra segundo a regra de QA/QC automático.
 * Retorna 'OREAS' | 'BLK' | 'DUP' ou null se for amostra normal.
 */
export function classifyAutoQaqcNumber(sampleNumber: number): AutoQaqcType | null {
  if (!Number.isFinite(sampleNumber) || !Number.isInteger(sampleNumber) || sampleNumber < 0) {
    return null;
  }

  let num3 = ((sampleNumber % 1000) + 1000) % 1000;
  if (num3 === 0) {
    num3 = 1000;
  }

  if (num3 === 1) {
    return 'BLK';
  }

  if (num3 % 5 !== 0) {
    return null;
  }

  const position = ((num3 - 1) % 175) + 1;

  if (OREAS_POSITION_SET.has(position)) {
    return 'OREAS';
  }
  if (BLK_POSITION_SET.has(position)) {
    return 'BLK';
  }
  if (DUP_POSITION_SET.has(position)) {
    return 'DUP';
  }

  return null;
}

/**
 * Verifica se o intervalo de faixas está pronto para geração automática ao vivo
 * (prefixos iguais, números válidos, e mesmo tamanho de dígitos para evitar disparos
 * enquanto o usuário ainda está digitando).
 */
export function getCompleteRangesForAutoFill(
  sampleRanges: SampleRange[],
  options?: { requireMatchingPadLength?: boolean }
): SampleRange[] {
  const requireMatchingPad = options?.requireMatchingPadLength ?? false;

  return (sampleRanges || []).filter((range) => {
    const first = (range.firstSampleCode || '').trim().toUpperCase();
    const last = (range.lastSampleCode || '').trim().toUpperCase();
    if (!first || !last) return false;

    const startInfo = parseSampleCodeDetails(first);
    const endInfo = parseSampleCodeDetails(last);
    if (!startInfo || !endInfo) return false;

    if (startInfo.prefix.toUpperCase() !== endInfo.prefix.toUpperCase()) return false;
    if (endInfo.num < startInfo.num) return false;
    if (endInfo.num - startInfo.num > MAX_AUTO_RANGE_SPAN) return false;
    if (requireMatchingPad && startInfo.padLength !== endInfo.padLength) return false;

    return true;
  });
}

/**
 * Gera a lista de padrões QA/QC automáticos para uma ou mais faixas de amostragem.
 * Preserva o prefixo e os zeros à esquerda.
 * - Para OREAS: preenche apenas o código da amostra (usuário escolhe o produto/lote).
 * - Para DUP: preenche apenas o código da amostra (usuário informa a metragem).
 * - Em faixas não contínuas, considera apenas as amostras dentro de cada faixa.
 */
export function generateAutoQaqcSamplesForRanges(sampleRanges: SampleRange[]): QaQcSample[] {
  const validRanges = getCompleteRangesForAutoFill(sampleRanges);
  if (validRanges.length === 0) return [];

  const seenCodes = new Set<string>();
  const generated: QaQcSample[] = [];
  const timestamp = Date.now();

  validRanges.forEach((range) => {
    const first = range.firstSampleCode.trim().toUpperCase();
    const last = range.lastSampleCode.trim().toUpperCase();
    const startInfo = parseSampleCodeDetails(first);
    const endInfo = parseSampleCodeDetails(last);
    if (!startInfo || !endInfo) return;

    const prefix = startInfo.prefix.toUpperCase();
    const padLength = Math.max(startInfo.padLength, endInfo.padLength);

    for (let num = startInfo.num; num <= endInfo.num; num += 1) {
      const qaqcType = classifyAutoQaqcNumber(num);
      if (!qaqcType) continue;

      const code = `${prefix}${String(num).padStart(padLength, '0')}`;
      if (seenCodes.has(code)) continue;
      seenCodes.add(code);

      generated.push({
        id: `q_auto_${timestamp}_${generated.length}_${Math.random().toString(36).slice(2, 6)}`,
        type: qaqcType,
        code,
        quantity: 1,
      });
    }
  });

  return generated;
}
