import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

/** Przyrostowy SHA-256 pliku czytanego w kawałkach. Wynik: 64 małe znaki szesnastkowe. */
export interface Sha256Stream {
  update(chunk: Uint8Array): void;
  digestHex(): string;
}

export function createSha256(): Sha256Stream {
  const hash = sha256.create();
  return {
    update: (chunk) => void hash.update(chunk),
    digestHex: () => bytesToHex(hash.digest()),
  };
}

export function sha256Hex(data: Uint8Array): string {
  return bytesToHex(sha256(data));
}
