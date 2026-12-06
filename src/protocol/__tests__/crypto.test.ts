import { beforeEach, describe, it } from 'node:test';
import { expect } from '../../test/expect';
import {
  COMMAND_CENTER_PUBLIC_KEY,
  createIdentity,
  decryptP2PMessage,
  encryptP2PMessage,
  getOrCreateIdentity,
  resetIdentity,
  signGlobalAlert,
  verifyGlobalAlert,
} from '../crypto';
import nacl from 'tweetnacl';

describe('crypto (Identity, E2EE, Command Center Signatures)', () => {
  beforeEach(() => {
    resetIdentity();
  });

  it('creates an identity with AEG-XXXX-XXXX senderId and caches it', () => {
    const id1 = getOrCreateIdentity();
    const id2 = getOrCreateIdentity();

    expect(id1.senderId).toMatch(/^AEG-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(id1.senderId).toBe(id2.senderId);
    expect(id1.boxPublicKeyBase64).toBe(id2.boxPublicKeyBase64);
  });

  it('encrypts and decrypts P2P messages end-to-end between two users', () => {
    const alice = createIdentity();
    const bob = createIdentity();
    const eve = createIdentity();

    const secretText = 'Spotkajmy się przy punkcie wody na Politechnice o 22:00.';
    const ciphertext = encryptP2PMessage(secretText, bob.boxPublicKeyBase64, alice.boxSecretKey);

    const decryptedByBob = decryptP2PMessage(ciphertext, alice.boxPublicKeyBase64, bob.boxSecretKey);
    expect(decryptedByBob).toBe(secretText);

    // Eavesdropper cannot decrypt
    const decryptedByEve = decryptP2PMessage(ciphertext, alice.boxPublicKeyBase64, eve.boxSecretKey);
    expect(decryptedByEve).toBeNull();
  });

  it('signs and verifies Global Alerts and rejects spoofed alerts', () => {
    const alertText = 'EWAKUACJA: Przerwany wał na Saskiej Kępie.';
    const validSig = signGlobalAlert(alertText);

    expect(verifyGlobalAlert(alertText, validSig)).toBe(true);
    expect(verifyGlobalAlert(alertText + ' FAKE', validSig)).toBe(false);

    // Attacker signs with their own Ed25519 key
    const attackerKp = nacl.sign.keyPair();
    const spoofedSig = signGlobalAlert(alertText, attackerKp.secretKey);
    expect(verifyGlobalAlert(alertText, spoofedSig, COMMAND_CENTER_PUBLIC_KEY)).toBe(false);
  });
});

describe('friend requests (zaproszenie po zeskanowaniu QR)', () => {
  it('recipient reads the sender name and key; ID must match the key; fits in one DM', async () => {
    const { createDemoIdentity, encodeFriendRequest, decodeFriendRequest, isFriendRequest } = await import('../crypto');
    const naclUtil = (await import('tweetnacl-util')).default;
    const a = createDemoIdentity(11);
    const b = createDemoIdentity(12);
    const payload = encodeFriendRequest('Kamil Ż.', b.boxPublicKeyBase64, a);
    expect(isFriendRequest(payload)).toBe(true);
    expect(naclUtil.decodeBase64(payload).length <= 210).toBe(true);
    const req = decodeFriendRequest(payload, a.senderId, b.boxSecretKey);
    expect(req?.name).toBe('Kamil Ż.');
    expect(req?.boxPublicKey).toBe(a.boxPublicKeyBase64);
    // Ktoś podaje cudze ID przy własnym kluczu → odrzucone.
    expect(decodeFriendRequest(payload, b.senderId, b.boxSecretKey)).toBe(null);
    // Zwykła wiadomość nie jest zaproszeniem.
    expect(isFriendRequest(encryptP2PMessage('hej', b.boxPublicKeyBase64, a.boxSecretKey))).toBe(false);
    // Bardzo długie imię jest przycinane, ramka nadal mieści się w limicie.
    const long = encodeFriendRequest('Ż'.repeat(200), b.boxPublicKeyBase64, a);
    expect(naclUtil.decodeBase64(long).length <= 210).toBe(true);
  });
});
