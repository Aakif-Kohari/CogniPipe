import { describe, expect, it } from '@jest/globals';
import { describeReceived, redactSecrets } from '../../errors/redaction.js';

describe('redaction edge cases', () => {
  it('redacts a longer secret fully when a shorter one is contained in it', () => {
    expect(redactSecrets('key abcdefghZZZZ', ['abcdefgh', 'abcdefghZZZZ'])).toBe('key [redacted]');
  });

  it('removes URL credentials from a rejected value', () => {
    expect(describeReceived('https://user:pw@')).toBe('https://[redacted]@');
    expect(describeReceived('https://example.com/a@b')).toBe('https://example.com/a@b');
  });

  it('bounds bigint, symbol and constructor names', () => {
    class Named {}
    Object.defineProperty(Named, 'name', { value: 'N'.repeat(500) });

    for (const value of [BigInt('9'.repeat(500)), Symbol('s'.repeat(500)), new Named()]) {
      expect(String(describeReceived(value)).length).toBeLessThan(130);
    }
  });

  it('does not echo an arbitrary length reported by an array Proxy', () => {
    const hostile = new Proxy([], {
      get: (target, key) => (key === 'length' ? 'X'.repeat(10_000) : Reflect.get(target, key)),
    });

    expect(describeReceived(hostile)).toBe('[Array]');
  });
});
