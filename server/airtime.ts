/**
 * LoRa time-on-air (Semtech AN1200.13). Mirrors the formula specified in AGENTS.md §2.A.
 * Agent 1 owns the client-side copy in `src/protocol/airtime.ts`; keep both in sync.
 *
 *   T_sym      = 2^SF / BW
 *   T_preamble = (n_preamble + 4.25) * T_sym
 *   n_payload  = 8 + max(ceil((8*PL - 4*SF + 28 + 16*CRC - 20*IH) / (4*(SF - 2*DE))) * (CR + 4), 0)
 *   T_packet   = T_preamble + n_payload * T_sym
 */
export interface LoraParams {
  spreadingFactor: number; // 7..12
  bandwidthHz: number;     // 125000 / 250000 / 500000
  codingRate: number;      // 1..4 => 4/5..4/8
  preambleSymbols: number;
  crc: boolean;
  implicitHeader: boolean;
  /** Low data rate optimisation; undefined = automatic (on when T_sym > 16 ms, i.e. SF11/SF12 @ 125 kHz). */
  lowDataRateOptimize?: boolean;
}

export const DEFAULT_LORA_PARAMS: LoraParams = {
  spreadingFactor: 9,
  bandwidthHz: 125_000,
  codingRate: 1,
  preambleSymbols: 8,
  crc: true,
  implicitHeader: false,
};

export function loraAirtimeMs(payloadBytes: number, params: Partial<LoraParams> = {}): number {
  const p = { ...DEFAULT_LORA_PARAMS, ...params };
  const sf = p.spreadingFactor;
  const tSym = (2 ** sf / p.bandwidthHz) * 1000;
  const de = (p.lowDataRateOptimize ?? tSym > 16) ? 1 : 0;
  const ih = p.implicitHeader ? 1 : 0;
  const crc = p.crc ? 1 : 0;
  const tPreamble = (p.preambleSymbols + 4.25) * tSym;
  const numerator = 8 * payloadBytes - 4 * sf + 28 + 16 * crc - 20 * ih;
  const nPayload = 8 + Math.max(Math.ceil(numerator / (4 * (sf - 2 * de))) * (p.codingRate + 4), 0);
  return tPreamble + nPayload * tSym;
}

/** EU 868 MHz duty-cycle budgets per transmitter (ETSI EN 300 220 / ERC Rec. 70-03). */
export interface DutyCycleConfig {
  windowMs: number;
  /** 868.0–868.6 MHz, 1% → 36 s/h. Used for PRIO_1..PRIO_3. */
  standardBudgetMs: number;
  /** 869.4–869.65 MHz, 10% → 360 s/h. Reserved for PRIO_0 alerts. */
  criticalBudgetMs: number;
}

export const DEFAULT_DUTY_CYCLE: DutyCycleConfig = {
  windowMs: 3_600_000,
  standardBudgetMs: 36_000,
  criticalBudgetMs: 360_000,
};
