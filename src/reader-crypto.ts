// src/reader-crypto.ts

export interface EncryptedDraft {
  iv: string;
  data: string;
  updatedAt: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function generateReaderKey(): Promise<string> {
  const raw = crypto.getRandomValues(new Uint8Array(32)); // 256-bit AES key
  return toBase64Url(raw);
}

async function importAesKey(keyStr: string): Promise<CryptoKey> {
  const raw = fromBase64Url(keyStr);
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptMarkdown(markdown: string, keyStr: string): Promise<EncryptedDraft> {
  const key = await importAesKey(keyStr);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(markdown);
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);

  return {
    iv: toBase64Url(iv),
    data: toBase64Url(new Uint8Array(cipherBuf)),
    updatedAt: new Date().toISOString(),
  };
}

export async function decryptMarkdown(payload: EncryptedDraft, keyStr: string): Promise<string> {
  const key = await importAesKey(keyStr);
  const iv = fromBase64Url(payload.iv);
  const cipherBytes = fromBase64Url(payload.data);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipherBytes);
  return new TextDecoder().decode(plainBuf);
}