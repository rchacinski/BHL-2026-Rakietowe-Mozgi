import nacl from 'tweetnacl';
import naclUtil from 'tweetnacl-util';

// tweetnacl-util is CommonJS: a default import works in Vite, Vitest, tsx and plain Node ESM alike
// (named imports break under Node ESM).
const { decodeBase64, decodeUTF8, encodeBase64, encodeUTF8 } = naclUtil;

const IDENTITY_STORAGE_KEY = 'aegis_mesh_identity_v1';

/**
 * Deterministic demo seed for the Crisis Command Center Ed25519 master keypair.
 * In production, the private key lives exclusively on the Command Center HSM/server,
 * while citizen apps only ship COMMAND_CENTER_PUBLIC_KEY.
 */
const COMMAND_CENTER_DEMO_SEED = new Uint8Array([
  0x41, 0x45, 0x47, 0x49, 0x53, 0x2d, 0x43, 0x4d,
  0x44, 0x2d, 0x42, 0x48, 0x4c, 0x2d, 0x32, 0x30,
  0x32, 0x36, 0x2d, 0x57, 0x41, 0x52, 0x53, 0x41,
  0x57, 0x2d, 0x53, 0x48, 0x49, 0x45, 0x4c, 0x44,
]);

const commandCenterKeyPair = nacl.sign.keyPair.fromSeed(COMMAND_CENTER_DEMO_SEED);

export const COMMAND_CENTER_PUBLIC_KEY: Uint8Array = commandCenterKeyPair.publicKey;
export const COMMAND_CENTER_PUBLIC_KEY_BASE64: string = encodeBase64(COMMAND_CENTER_PUBLIC_KEY);
export const COMMAND_CENTER_SECRET_KEY: Uint8Array = commandCenterKeyPair.secretKey;
export const COMMAND_CENTER_ID = 'CMD-0001-0001';

export interface OmniNodeIdentity {
  senderId: string;
  signPublicKey: Uint8Array;
  signSecretKey: Uint8Array;
  boxPublicKey: Uint8Array;
  boxSecretKey: Uint8Array;
  signPublicKeyBase64: string;
  boxPublicKeyBase64: string;
}

interface StoredIdentityJson {
  senderId: string;
  signPublicKey: string;
  signSecretKey: string;
  boxPublicKey: string;
  boxSecretKey: string;
}

let inMemoryIdentity: OmniNodeIdentity | null = null;

function getBrowserLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      return window.localStorage;
    }
  } catch {
    // Ignore security/environment errors when localStorage is unavailable
  }
  return null;
}

/**
 * Derives a human-readable 4-byte fingerprint ID: "AEG-XXXX-XXXX"
 * from a public key using nacl.hash (SHA-512).
 */
export function deriveSenderId(publicKey: Uint8Array): string {
  const digest = nacl.hash(publicKey);
  const b0 = digest[0].toString(16).padStart(2, '0').toUpperCase();
  const b1 = digest[1].toString(16).padStart(2, '0').toUpperCase();
  const b2 = digest[2].toString(16).padStart(2, '0').toUpperCase();
  const b3 = digest[3].toString(16).padStart(2, '0').toUpperCase();
  return `AEG-${b0}${b1}-${b2}${b3}`;
}

function serializeIdentity(id: OmniNodeIdentity): string {
  const payload: StoredIdentityJson = {
    senderId: id.senderId,
    signPublicKey: encodeBase64(id.signPublicKey),
    signSecretKey: encodeBase64(id.signSecretKey),
    boxPublicKey: encodeBase64(id.boxPublicKey),
    boxSecretKey: encodeBase64(id.boxSecretKey),
  };
  return JSON.stringify(payload);
}

function deserializeIdentity(raw: string): OmniNodeIdentity | null {
  try {
    const parsed = JSON.parse(raw) as StoredIdentityJson;
    if (
      !parsed.senderId ||
      !parsed.signPublicKey ||
      !parsed.signSecretKey ||
      !parsed.boxPublicKey ||
      !parsed.boxSecretKey
    ) {
      return null;
    }
    return {
      senderId: parsed.senderId,
      signPublicKey: decodeBase64(parsed.signPublicKey),
      signSecretKey: decodeBase64(parsed.signSecretKey),
      boxPublicKey: decodeBase64(parsed.boxPublicKey),
      boxSecretKey: decodeBase64(parsed.boxSecretKey),
      signPublicKeyBase64: parsed.signPublicKey,
      boxPublicKeyBase64: parsed.boxPublicKey,
    };
  } catch {
    return null;
  }
}

/**
 * Generates a fresh cryptographic identity (Ed25519 + X25519) without reading storage.
 */
export function createIdentity(): OmniNodeIdentity {
  const signKp = nacl.sign.keyPair();
  const boxKp = nacl.box.keyPair();
  const senderId = deriveSenderId(boxKp.publicKey);

  return {
    senderId,
    signPublicKey: signKp.publicKey,
    signSecretKey: signKp.secretKey,
    boxPublicKey: boxKp.publicKey,
    boxSecretKey: boxKp.secretKey,
    signPublicKeyBase64: encodeBase64(signKp.publicKey),
    boxPublicKeyBase64: encodeBase64(boxKp.publicKey),
  };
}

/**
 * Returns the persisted local identity from localStorage (or creates and persists a new one).
 * Falls back to an in-memory singleton in non-browser environments.
 */
export function getOrCreateIdentity(): OmniNodeIdentity {
  if (inMemoryIdentity) {
    return inMemoryIdentity;
  }

  const storage = getBrowserLocalStorage();

  if (storage) {
    const stored = storage.getItem(IDENTITY_STORAGE_KEY);
    if (stored) {
      const parsed = deserializeIdentity(stored);
      if (parsed) {
        inMemoryIdentity = parsed;
        return parsed;
      }
    }
  }

  const created = createIdentity();
  inMemoryIdentity = created;

  if (storage) {
    try {
      storage.setItem(IDENTITY_STORAGE_KEY, serializeIdentity(created));
    } catch {
      // Ignore storage quota errors in restricted environments
    }
  }

  return created;
}

/**
 * Clears cached/persisted identity (useful for testing or key rotation).
 */
export function resetIdentity(): void {
  inMemoryIdentity = null;
  const storage = getBrowserLocalStorage();
  if (storage) {
    storage.removeItem(IDENTITY_STORAGE_KEY);
  }
}

/**
 * Encrypts a P2P message using X25519 + XSalsa20-Poly1305 (NaCl box).
 * Returns a base64 string containing `nonce (24B) || ciphertext`.
 */
export function encryptP2PMessage(
  plaintext: string,
  recipientPubKeyBase64: string,
  mySecretKey: Uint8Array
): string {
  const recipientPubKey = decodeBase64(recipientPubKeyBase64);
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const messageBytes = decodeUTF8(plaintext);
  const boxed = nacl.box(messageBytes, nonce, recipientPubKey, mySecretKey);

  const combined = new Uint8Array(nonce.length + boxed.length);
  combined.set(nonce, 0);
  combined.set(boxed, nonce.length);
  return encodeBase64(combined);
}

/**
 * Decrypts a P2P message produced by `encryptP2PMessage`.
 * Returns null if decryption or authentication (Poly1305 MAC) fails.
 */
export function decryptP2PMessage(
  encryptedBase64: string,
  senderPubKeyBase64: string,
  mySecretKey: Uint8Array
): string | null {
  try {
    const combined = decodeBase64(encryptedBase64);
    if (combined.length <= nacl.box.nonceLength) {
      return null;
    }
    const nonce = combined.subarray(0, nacl.box.nonceLength);
    const boxed = combined.subarray(nacl.box.nonceLength);
    const senderPubKey = decodeBase64(senderPubKeyBase64);
    const opened = nacl.box.open(boxed, nonce, senderPubKey, mySecretKey);
    if (!opened) {
      return null;
    }
    return encodeUTF8(opened);
  } catch {
    return null;
  }
}

/**
 * Legacy text-only variant (kept for tests / tools). The mesh uses `signFrame` / `verifyFrame`.
 * Signs a Global Alert text with the Command Center's Ed25519 private key.
 * Returns a 64-byte detached Ed25519 signature.
 */
export function signGlobalAlert(
  text: string,
  secretKey: Uint8Array = COMMAND_CENTER_SECRET_KEY
): Uint8Array {
  const msgBytes = decodeUTF8(text);
  return nacl.sign.detached(msgBytes, secretKey);
}

/**
 * Builds the bytes covered by a frame signature: the whole frame without the trailing
 * signature, with byte 1 (Priority & TTL) masked to 0x00. Relays decrement TTL on every hop,
 * so the signature MUST NOT cover byte 1 (AGENTS.md §3 "Packet_ID and signature rules").
 * Unlike signing only `payloadText`, this also authenticates type, sender, timestamp,
 * lat/lon and subtype — an attacker cannot replay a genuine alert text at another location.
 */
export function frameSigningBytes(frameWithoutSig: Uint8Array): Uint8Array {
  const m = frameWithoutSig.slice();
  if (m.length > 1) m[1] = 0x00;
  return m;
}

/** Signs an encoded frame (without trailer) with the Command Center key. Returns 64 B. */
export function signFrame(
  frameWithoutSig: Uint8Array,
  secretKey: Uint8Array = COMMAND_CENTER_SECRET_KEY
): Uint8Array {
  return nacl.sign.detached(frameSigningBytes(frameWithoutSig), secretKey);
}

/**
 * Verifies a complete frame whose last 64 bytes are an Ed25519 signature over
 * `frameSigningBytes(frame[0 .. len-64])`. Robust against TTL changes made by relays.
 */
export function verifyFrame(
  frame: Uint8Array,
  publicKey: Uint8Array = COMMAND_CENTER_PUBLIC_KEY
): boolean {
  try {
    const sigLen = nacl.sign.signatureLength;
    if (frame.length <= sigLen) return false;
    const body = frame.subarray(0, frame.length - sigLen);
    const sig = frame.subarray(frame.length - sigLen);
    return nacl.sign.detached.verify(frameSigningBytes(body), sig, publicKey);
  } catch {
    return false;
  }
}

/**
 * Deterministic demo identity (same keys in every browser), used for the pre-seeded demo
 * contacts so that the "friend" phone in the simulator can really decrypt DMs and answer
 * with an ACK. NEVER use for real users.
 */
export function createDemoIdentity(seedByte: number): OmniNodeIdentity {
  const boxKp = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(seedByte & 0xff));
  const signKp = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill((seedByte + 1) & 0xff));
  return {
    senderId: deriveSenderId(boxKp.publicKey),
    signPublicKey: signKp.publicKey,
    signSecretKey: signKp.secretKey,
    boxPublicKey: boxKp.publicKey,
    boxSecretKey: boxKp.secretKey,
    signPublicKeyBase64: encodeBase64(signKp.publicKey),
    boxPublicKeyBase64: encodeBase64(boxKp.publicKey),
  };
}

/**
 * Verifies a Global Alert Ed25519 signature against the hardcoded COMMAND_CENTER_PUBLIC_KEY.
 * Rejects tampered text, wrong keys, or malformed signatures.
 */
export function verifyGlobalAlert(
  text: string,
  sig: Uint8Array,
  publicKey: Uint8Array = COMMAND_CENTER_PUBLIC_KEY
): boolean {
  try {
    if (sig.length !== nacl.sign.signatureLength) {
      return false;
    }
    const msgBytes = decodeUTF8(text);
    return nacl.sign.detached.verify(msgBytes, sig, publicKey);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ zaproszenia do znajomych */

/**
 * Zaproszenie do znajomych wysyłane przez sieć, gdy ktoś zeskanuje mój kod QR. Jedzie jako zwykła
 * wiadomość prywatna (P2P_DM), ale jej bajty to:
 *   „FRQ1” (4 B) ‖ klucz publiczny X25519 nadawcy (32 B) ‖ nonce (24 B) ‖ NaCl box(imię nadawcy).
 * Odbiorca nie ma jeszcze klucza nadawcy, więc klucz jedzie jawnie; ID nadawcy to odcisk tego
 * klucza, więc podszycie się pod kogoś innego nie przejdzie. Imię jest szyfrowane dla odbiorcy.
 */
const FRIEND_REQUEST_MAGIC = [0x46, 0x52, 0x51, 0x31];
/** Imię w zaproszeniu — tyle bajtów UTF-8 (cała ramka mieści się w limicie 210 B wiadomości). */
export const FRIEND_REQUEST_NAME_MAX = 100;

export function encodeFriendRequest(name: string, recipientPubKeyBase64: string, me: Pick<OmniNodeIdentity, 'boxPublicKey' | 'boxSecretKey'>): string {
  let nameBytes = decodeUTF8(name.trim());
  if (nameBytes.length > FRIEND_REQUEST_NAME_MAX) {
    let cut = FRIEND_REQUEST_NAME_MAX;
    while (cut > 0 && (nameBytes[cut] & 0xc0) === 0x80) cut--; // nie tniemy znaku UTF-8 w połowie
    nameBytes = nameBytes.slice(0, cut);
  }
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const boxed = nacl.box(nameBytes, nonce, decodeBase64(recipientPubKeyBase64), me.boxSecretKey);
  const out = new Uint8Array(4 + 32 + nonce.length + boxed.length);
  out.set(FRIEND_REQUEST_MAGIC, 0);
  out.set(me.boxPublicKey, 4);
  out.set(nonce, 36);
  out.set(boxed, 36 + nonce.length);
  return encodeBase64(out);
}

export function isFriendRequest(payloadBase64: string): boolean {
  try {
    const b = decodeBase64(payloadBase64);
    return b.length > 60 && FRIEND_REQUEST_MAGIC.every((v, i) => b[i] === v);
  } catch {
    return false;
  }
}

export interface FriendRequest {
  senderId: string;
  name: string;
  boxPublicKey: string;
}

/** Odczytuje zaproszenie; `null`, gdy to nie zaproszenie, jest uszkodzone albo ID nie pasuje do klucza. */
export function decodeFriendRequest(payloadBase64: string, claimedSenderId: string, mySecretKey: Uint8Array): FriendRequest | null {
  if (!isFriendRequest(payloadBase64)) return null;
  try {
    const b = decodeBase64(payloadBase64);
    const key = b.slice(4, 36);
    if (deriveSenderId(key) !== claimedSenderId) return null;
    const nonce = b.slice(36, 36 + nacl.box.nonceLength);
    const opened = nacl.box.open(b.slice(36 + nacl.box.nonceLength), nonce, key, mySecretKey);
    if (!opened) return null;
    return { senderId: claimedSenderId, name: encodeUTF8(opened), boxPublicKey: encodeBase64(key) };
  } catch {
    return null;
  }
}
