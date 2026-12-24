import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const DIR = fileURLToPath(new URL('../../../sdk/test-vectors/', import.meta.url));
const read = (f: string) => readFileSync(DIR + f, 'utf8');

describe('shared test vectors', () => {
  it('derive the RFC 8032 public keys and signatures', () => {
    const { cases } = JSON.parse(read('ed25519-rfc8032.json'));
    expect(cases[0].publicKey).toBe('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
    expect(cases[0].signature).toBe(
      'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
    );
    expect(cases[1].publicKey).toBe('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c');
    expect(cases[2].publicKey).toBe('fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025');
  });

  it('are reproducible', () => {
    const before = read('manifests.json') + read('ed25519-rfc8032.json');
    execFileSync('node', [fileURLToPath(new URL('../scripts/gen-vectors.ts', import.meta.url))]);
    expect(read('manifests.json') + read('ed25519-rfc8032.json')).toBe(before);
  });
});
