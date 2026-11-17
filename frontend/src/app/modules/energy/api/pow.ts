/**
 * حل معمای محاسباتی پیش از درخواست کد ورود (energy_portal/pow.py).
 * سرور sha256(salt + n) را با امضا می‌دهد؛ مرورگر n را در بازه‌ی [0, max] می‌جوید (میانگین نیمی از max).
 * با Web Crypto مرورگر و بی‌کتابخانه و سرویس بیرونی؛ هر دسته‌ی چندصدتایی هم‌زمان حساب می‌شود تا صفحه نایستد.
 */
export interface PowChallenge {
  algorithm: string;
  challenge: string;
  salt: string;
  signature: string;
  max: number;
}

export interface PowSolution {
  challenge: string;
  salt: string;
  signature: string;
  number: number;
}

const BATCH = 500;

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function sameBytes(buffer: ArrayBuffer, target: Uint8Array): boolean {
  const bytes = new Uint8Array(buffer);
  if (bytes.length !== target.length) return false;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] !== target[i]) return false;
  return true;
}

export async function solvePow(ch: PowChallenge): Promise<PowSolution> {
  const subtle = globalThis.crypto?.subtle;
  if (ch.algorithm !== 'SHA-256' || !subtle || !/^[0-9a-f]{64}$/.test(ch.challenge)) {
    throw new Error('POW_UNSUPPORTED');
  }
  const target = hexToBytes(ch.challenge);
  const encoder = new TextEncoder();
  for (let start = 0; start <= ch.max; start += BATCH) {
    const end = Math.min(start + BATCH - 1, ch.max);
    const work: Promise<ArrayBuffer>[] = [];
    for (let n = start; n <= end; n++) work.push(subtle.digest('SHA-256', encoder.encode(`${ch.salt}${n}`)));
    const digests = await Promise.all(work);
    const hit = digests.findIndex(d => sameBytes(d, target));
    if (hit >= 0) {
      return { challenge: ch.challenge, salt: ch.salt, signature: ch.signature, number: start + hit };
    }
  }
  throw new Error('POW_UNSOLVED');
}
