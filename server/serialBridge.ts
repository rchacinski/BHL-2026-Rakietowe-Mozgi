/**
 * Optional bridge to a physical ESP32 LoRa node over USB serial (`serialport` package).
 *
 * Line protocol (must match firmware): one OMNI-BIN-v1 frame per line, lowercase/uppercase hex,
 * terminated by '\n'. Lines that are not valid hex frames are treated as firmware logs.
 *
 * The physical radio is attached to one simulator node (default: GW-SRD):
 *  - frames received over the air are injected into the mesh at that node,
 *  - frames the node receives from the mesh are written to the radio.
 */
import { bytesToHex, hexToBytes, validateFrame } from '../src/network/frameHeader';
import { LruSet } from '../src/network/lruSet';
import type { MeshSimulator } from './meshSimulator';

export interface SerialBridgeOptions {
  path: string;
  baudRate?: number;
  nodeId: string;
  log?: (...args: unknown[]) => void;
}

export interface SerialBridge {
  close(): Promise<void>;
}

export async function startSerialBridge(sim: MeshSimulator, opts: SerialBridgeOptions): Promise<SerialBridge | null> {
  const log = opts.log ?? console.log;
  if (!sim.hasNode(opts.nodeId)) {
    log(`[serial] node ${opts.nodeId} does not exist — bridge disabled`);
    return null;
  }
  let mod: any;
  try {
    const name = 'serialport';
    mod = await import(/* @vite-ignore */ name);
  } catch {
    log('[serial] package "serialport" is not installed — run `npm i serialport` to use real LoRa hardware');
    return null;
  }

  const port = new mod.SerialPort({ path: opts.path, baudRate: opts.baudRate ?? 115200 });
  const parser = port.pipe(new mod.ReadlineParser({ delimiter: '\n' }));
  // packet_ids that came from the radio — never echo them back to the air.
  const fromRadio = new LruSet<string>(1000);

  parser.on('data', (line: string) => {
    const text = line.trim();
    if (!/^([0-9a-fA-F]{2})+$/.test(text)) {
      if (text) log(`[serial] firmware: ${text}`);
      return;
    }
    const frame = hexToBytes(text);
    const v = validateFrame(frame);
    if (!v.ok) {
      log(`[serial] dropped malformed radio frame: ${v.reason}`);
      return;
    }
    fromRadio.add(v.header.packetId);
    const res = sim.inject(opts.nodeId, frame);
    if (!res.ok && res.reason !== 'DUPLICATE') log(`[serial] inject failed: ${res.reason}`);
  });

  const unsubscribe = sim.onDeliver((nodeId, frame, header) => {
    if (nodeId !== opts.nodeId || fromRadio.has(header.packetId)) return;
    port.write(bytesToHex(frame) + '\n');
  });

  port.on('error', (err: Error) => log(`[serial] ${err.message}`));
  log(`[serial] bridging ${opts.path} ↔ ${opts.nodeId}`);

  return {
    close: () =>
      new Promise<void>((resolve) => {
        unsubscribe();
        port.close(() => resolve());
      }),
  };
}
