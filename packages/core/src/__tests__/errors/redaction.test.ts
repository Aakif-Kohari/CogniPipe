import {
  MAX_ERROR_TEXT_CHARS,
  MAX_RECEIVED_STRING_CHARS,
  boundedErrorText,
  describeReceived,
  excerpt,
  redactSecrets,
  sanitizeCause,
} from '../../errors/redaction';

describe('excerpt', () => {
  it.each([
    [42, '42'],
    [undefined, 'undefined'],
    [null, 'null'],
    [{ toString: () => 'custom' }, 'custom'],
  ])('converts the non-string %p instead of throwing', (value, expected) => {
    expect(excerpt(value)).toBe(expected);
  });

  it('bounds a converted non-string value', () => {
    expect(excerpt({ toString: () => 'y'.repeat(100) }, 10)).toBe(
      'yyyyyyyyyy… [truncated, 90 more characters]',
    );
  });

  it('never throws on a value that cannot be converted', () => {
    expect(excerpt(Object.create(null))).toBe('[unprintable value]');
    expect(excerpt(Symbol('s'))).toBe('Symbol(s)');
  });

  it('returns a string shorter than the bound unchanged', () => {
    expect(excerpt('short')).toBe('short');
  });

  it('returns a string exactly at the bound unchanged', () => {
    const value = 'x'.repeat(MAX_RECEIVED_STRING_CHARS);
    expect(excerpt(value)).toBe(value);
  });

  it('truncates and reports how many characters were hidden', () => {
    const value = 'x'.repeat(MAX_RECEIVED_STRING_CHARS + 20);
    const result = excerpt(value);
    expect(result.startsWith('x'.repeat(MAX_RECEIVED_STRING_CHARS))).toBe(true);
    expect(result).toContain('[truncated, 20 more characters]');
  });

  it('honours a custom bound', () => {
    expect(excerpt('abcdefghij', 3)).toBe('abc… [truncated, 7 more characters]');
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY])(
    'falls back to the default bound for the invalid limit %p',
    limit => {
      const value = 'x'.repeat(MAX_RECEIVED_STRING_CHARS + 1);
      expect(excerpt(value, limit)).toContain('[truncated, 1 more characters]');
    },
  );
});

describe('redactSecrets', () => {
  it('replaces every occurrence of a secret', () => {
    expect(redactSecrets('tok abc and abc again', ['abc'])).toBe(
      'tok [redacted] and [redacted] again',
    );
  });

  it('redacts multiple distinct secrets', () => {
    expect(redactSecrets('a=1 b=2', ['1', '2'])).toBe('a=[redacted] b=[redacted]');
  });

  it('returns the text unchanged when no secrets are supplied', () => {
    expect(redactSecrets('nothing to hide')).toBe('nothing to hide');
  });

  it('skips empty entries so an unset variable cannot blank the message', () => {
    expect(redactSecrets('keep me', [''])).toBe('keep me');
  });

  it('treats regex metacharacters in a secret literally', () => {
    expect(redactSecrets('value a.b*c here', ['a.b*c'])).toBe('value [redacted] here');
  });
});

describe('boundedErrorText', () => {
  it('redacts before truncating so a split token cannot survive', () => {
    const secret = 'SUPERSECRETTOKEN';
    // 400 + "[redacted]" + "tail" stays under the 500-char bound, so the marker is intact;
    // truncating FIRST would have left "SUPERSECRET…" cut at an arbitrary point.
    const text = `${'x'.repeat(400)}${secret}tail`;
    const result = boundedErrorText(text, [secret]);
    expect(result).not.toContain('SUPERSECRET');
    expect(result).toContain('[redacted]');
  });

  it('removes a secret that straddles the truncation boundary', () => {
    const secret = 'SUPERSECRETTOKEN';
    const text = `${'x'.repeat(MAX_ERROR_TEXT_CHARS - 5)}${secret}`;
    const result = boundedErrorText(text, [secret]);
    expect(result).not.toContain('SUPERSECRET');
    expect(result).not.toContain('SUPER');
  });

  it('bounds a long body with no secrets', () => {
    const result = boundedErrorText('y'.repeat(MAX_ERROR_TEXT_CHARS + 10));
    expect(result).toContain('[truncated, 10 more characters]');
  });

  it('leaves a short secret-free body untouched', () => {
    expect(boundedErrorText('connection refused')).toBe('connection refused');
  });
});

describe('describeReceived', () => {
  it.each([null, undefined])('passes %p through unchanged', value => {
    expect(describeReceived(value)).toBe(value);
  });

  it.each([0, 123, -1, 1.5])('passes the finite number %p through unchanged', value => {
    expect(describeReceived(value)).toBe(value);
  });

  it.each([true, false])('passes the boolean %p through unchanged', value => {
    expect(describeReceived(value)).toBe(value);
  });

  it('passes a short string through unchanged', () => {
    expect(describeReceived('FetchData')).toBe('FetchData');
  });

  it('excerpts a long string', () => {
    const result = describeReceived('s'.repeat(500));
    expect(typeof result).toBe('string');
    expect(result as string).toContain('[truncated, 420 more characters]');
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    'stringifies the non-JSON-serialisable number %p',
    value => {
      expect(typeof describeReceived(value)).toBe('string');
      expect(() => JSON.stringify(describeReceived(value))).not.toThrow();
    },
  );

  it('stringifies a bigint', () => {
    expect(describeReceived(BigInt(10))).toBe('10n');
  });

  it('stringifies a symbol', () => {
    expect(describeReceived(Symbol('tag'))).toBe('Symbol(tag)');
  });

  it('reduces a function to a label', () => {
    expect(describeReceived(() => undefined)).toBe('[function]');
  });

  it('reduces an array to its length without copying entries', () => {
    expect(describeReceived(['secret-a', 'secret-b'])).toBe('[Array(length=2)]');
  });

  it('reduces a plain object without copying its values', () => {
    expect(describeReceived({ token: 'super-secret' })).toBe('[Object]');
  });

  it('reduces a null-prototype object to [Object]', () => {
    const bare = Object.create(null) as Record<string, unknown>;
    bare.token = 'super-secret';
    expect(describeReceived(bare)).toBe('[Object]');
  });

  it('uses the constructor name for a built-in instance', () => {
    expect(describeReceived(new Date(0))).toBe('[Date]');
    expect(describeReceived(new Map())).toBe('[Map]');
  });

  it('uses the constructor name for a class instance', () => {
    class Payload {}
    expect(describeReceived(new Payload())).toBe('[Payload]');
  });

  it('returns [uninspectable] for a revoked Proxy instead of throwing', () => {
    const { proxy, revoke } = Proxy.revocable({} as Record<string, unknown>, {});
    revoke();
    expect(describeReceived(proxy)).toBe('[uninspectable]');
  });

  it('always produces a JSON-serialisable result', () => {
    const samples: unknown[] = [null, 1, 'x'.repeat(300), {}, [], new Date(0), BigInt(1)];
    for (const sample of samples) {
      expect(() => JSON.stringify(describeReceived(sample))).not.toThrow();
    }
  });
});

describe('sanitizeCause', () => {
  it('returns undefined for a non-error value', () => {
    expect(sanitizeCause('raw string failure')).toBeUndefined();
    expect(sanitizeCause(null)).toBeUndefined();
    expect(sanitizeCause(undefined)).toBeUndefined();
  });

  it('returns undefined for a revoked Proxy instead of throwing', () => {
    const { proxy, revoke } = Proxy.revocable({} as Record<string, unknown>, {});
    revoke();
    expect(sanitizeCause(proxy)).toBeUndefined();
  });

  it('redacts the secret from the message', () => {
    const cause = sanitizeCause(new Error('rejected token abc123'), ['abc123']);
    expect(cause?.message).toBe('rejected token [redacted]');
  });

  it('bounds a long message', () => {
    const cause = sanitizeCause(new Error('z'.repeat(MAX_ERROR_TEXT_CHARS + 5)));
    expect(cause?.message).toContain('[truncated, 5 more characters]');
  });

  it('preserves the original name', () => {
    expect(sanitizeCause(new TypeError('Failed to fetch'))?.name).toBe('TypeError');
  });

  it('preserves a string code from the error itself', () => {
    const err = Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' });
    expect((sanitizeCause(err) as Error & { code?: string }).code).toBe('ECONNREFUSED');
  });

  it('reads the code from the nested cause where Node puts it', () => {
    const outer = new Error('fetch failed', {
      cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }),
    });
    expect((sanitizeCause(outer) as Error & { code?: string }).code).toBe('ENOTFOUND');
  });

  it('ignores a non-string code', () => {
    const err = Object.assign(new Error('boom'), { code: 42 });
    expect((sanitizeCause(err) as Error & { code?: string }).code).toBeUndefined();
  });

  it('never re-attaches the original error as .cause', () => {
    const original = new Error('token abc123 leaked');
    const cause = sanitizeCause(original, ['abc123']) as Error & { cause?: unknown };
    expect(cause).not.toBe(original);
    expect(cause.cause).toBeUndefined();
  });

  it('redacts a secret that appears in name or code too', () => {
    const err = Object.assign(new Error('x'), { name: 'Err-abc123', code: 'E_abc123' });
    const cause = sanitizeCause(err, ['abc123']) as Error & { code?: string };
    expect(cause.name).toBe('Err-[redacted]');
    expect(cause.code).toBe('E_[redacted]');
  });

  it('keeps the default name when the caught value has no name property', () => {
    const cause = sanitizeCause({ message: 'duck-typed failure from another realm' });
    expect(cause?.name).toBe('Error');
    expect(cause?.message).toBe('duck-typed failure from another realm');
  });

  it('keeps the default name when the original name is an empty string', () => {
    const err = Object.assign(new Error('boom'), { name: '' });
    expect(sanitizeCause(err)?.name).toBe('Error');
  });
});
