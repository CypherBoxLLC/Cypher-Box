/**
 * An account path the way bitcoinjs reads it: hardened steps marked with ', nothing after the last one.
 *
 * Exports write a hardened step as ', h or H, and all three mean the same. bitcoinjs only knows ', and takes the rest
 * as a plain number without complaining: m/84h/0h/0h goes into the transaction to sign as m/84/0/0, where the signing
 * device has no key. A slash left at the end adds a step the same way.
 */
export function normalizeDerivationPath<T>(path: T): T | string {
  // an export can leave the path out: the vault then uses its default
  return typeof path === 'string' ? path.replace(/h/gi, "'").replace(/\/+$/, '') : path;
}
