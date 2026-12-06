// LoRa time-on-air (Semtech AN1200.13) and ETSI EN 300 220 duty-cycle maths for EU 868 MHz.

export const DUTY_CYCLE_BUDGET_MS = 36_000; // 1% of 3 600 000 ms
export const DUTY_WINDOW_MS = 3_600_000;

export type SpreadingFactor = 7 | 8 | 9 | 10 | 11 | 12;

export interface LoraParams {
  sf: SpreadingFactor;
  bandwidthHz: number;
  codingRate: 1 | 2 | 3 | 4; // 4/5 … 4/8
  preambleSymbols: number;
  explicitHeader: boolean;
  crc: boolean;
}

export const DEFAULT_LORA: LoraParams = {
  sf: 9,
  bandwidthHz: 125_000,
  codingRate: 1,
  preambleSymbols: 8,
  explicitHeader: true,
  crc: true,
};

/** Time on air of one LoRa frame with `payloadBytes` bytes, in milliseconds. */
export function loraTimeOnAirMs(payloadBytes: number, p: Partial<LoraParams> = {}): number {
  const { sf, bandwidthHz, codingRate, preambleSymbols, explicitHeader, crc } = { ...DEFAULT_LORA, ...p };
  const tSym = (2 ** sf / bandwidthHz) * 1000;
  const lowDataRateOptimize = tSym > 16 ? 1 : 0; // mandated for SF11/SF12 at 125 kHz
  const tPreamble = (preambleSymbols + 4.25) * tSym;
  const ih = explicitHeader ? 0 : 1;
  const num = 8 * payloadBytes - 4 * sf + 28 + 16 * (crc ? 1 : 0) - 20 * ih;
  const den = 4 * (sf - 2 * lowDataRateOptimize);
  const payloadSymbols = 8 + Math.max(Math.ceil(num / den) * (codingRate + 4), 0);
  return tPreamble + payloadSymbols * tSym;
}

/** How many frames of this size one node may send per hour within the 1% duty cycle. */
export function framesPerHour(payloadBytes: number, p: Partial<LoraParams> = {}): number {
  return Math.floor(DUTY_CYCLE_BUDGET_MS / loraTimeOnAirMs(payloadBytes, p));
}
