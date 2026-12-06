// src/shared/contracts.ts — WSPÓLNY KONTRAKT DLA WSZYSTKICH 4 AGENTÓW (NIE MODYFIKOWAĆ BEZ ZGODY ZESPOŁU)

export enum MsgType {
  GLOBAL_ALERT = 0x1,
  HAZARD_REPORT = 0x2,
  RESOURCE_UPDATE = 0x3,
  P2P_DM = 0x4,
  ACK = 0x5,
}

export enum Priority {
  CRITICAL = 0, // Alerty globalne służb
  HIGH = 1,     // Zgłoszenia zagrożeń obywateli
  MEDIUM = 2,   // Aktualizacje zasobów (woda, prąd, schrony)
  LOW = 3,      // Prywatne wiadomości P2P
}

export enum HazardCode {
  FLOOD = 0x01,
  FIRE = 0x02,
  POWER_OUTAGE = 0x03,
  MEDICAL_EMERGENCY = 0x04,
  ROAD_BLOCKED = 0x05,
}

export enum ResourceCode {
  WATER = 0x10,
  GENERATOR = 0x11,
  SHELTER = 0x12,
  MEDICAL_POINT = 0x13,
}

export interface DecodedPacket {
  version: number;
  type: MsgType;
  priority: Priority;
  ttl: number;
  packetId: string;   // 16-znakowy hex (64-bit hash)
  senderId: string;   // np. "AEG-7F9A-3C12"
  targetId: string;   // "BROADCAST" lub ID odbiorcy
  timestamp: number;  // Unix seconds
  lat: number;
  lon: number;
  subtype: number;    // HazardCode lub ResourceCode
  payloadText: string;
  rawByteLength: number;
  isVerifiedSignature?: boolean;
}

export interface MeshNode {
  id: string;
  label: string;
  type: 'CITIZEN_PHONE' | 'LORA_GATEWAY' | 'COMMAND_CENTER';
  lat: number;
  lon: number;
  online: boolean;
  airtimeUsedMs: number; // z limitu 36000 ms/h (ETSI 1% Duty Cycle)
}

export interface PacketHopEvent {
  packetId: string;
  fromNodeId: string;
  toNodeId: string;
  ttlRemaining: number;
  priority: Priority;
  linkType: 'BLE_P2P' | 'LORA_868MHZ';
  timestamp: number;
}
