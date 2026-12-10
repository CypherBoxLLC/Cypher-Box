import * as bitcoin from 'bitcoinjs-lib';
import b58 from 'bs58check';

import ecc from '../../blue_modules/noble_ecc';

// Decoding a taproot address (bc1p...) checks its key against the curve, which needs the curve
// library registered. The wallet classes register this same instance; doing it again is a no-op.
bitcoin.initEccLib(ecc);

/**
 * True when `destination` is a Bitcoin mainnet on-chain address in any standard format: bech32
 * (bc1q...), taproot (bc1p...) and the older base58 formats (1... and 3...).
 *
 * The address is decoded and its checksum verified, so this never mistakes a Liquid address, a
 * Lightning request or a username for a Bitcoin address because it begins with the same characters.
 * The screens that send from a Lightning account used to ask "does it start with bc", which left the
 * base58 formats out: they passed the Send screen's own validation and were then refused (Strike) or
 * handled as a Liquid address (CoinOS).
 */
export function isBitcoinOnchainAddress(destination: unknown): boolean {
    const trimmed = typeof destination === 'string' ? destination.trim() : '';
    if (!trimmed) return false;
    try {
        bitcoin.address.toOutputScript(trimmed, bitcoin.networks.bitcoin);
        return true;
    } catch (_) {
        return false;
    }
}

function isBase58Check(value: string): boolean {
    try {
        b58.decode(value);
        return true;
    } catch (_) {
        return false;
    }
}

/**
 * A destination that was typed, pasted or scanned, as the Send screen should receive it.
 *
 * Lightning requests, usernames and bech32 addresses are case-insensitive, and a QR code often
 * carries them in capitals, so they are lower-cased. Base58 is case-sensitive: lower-casing one of
 * those addresses yields a different, invalid string. That covers Bitcoin's older formats (1... and
 * 3...) and Liquid's base58 ones (VJL..., G..., Q...), so anything that decodes as base58 with a
 * valid checksum is passed on exactly as written.
 */
export function normalizeSendDestination(raw: unknown): string {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return isBase58Check(trimmed) ? trimmed : trimmed.toLowerCase();
}
