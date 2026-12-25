/**
 * Where the bitcoin for a USDT sale comes from, and how the Bark Vault pays it.
 *
 * The sell flow (sellConversion.ts) books a quote and hands back an address
 * and an exact amount. Which vault pays that is decided here:
 *
 *   - The Hot and Cold Vaults pay on chain through the app's existing vault
 *     send, which picks capsules, prices the miner fee and broadcasts. This
 *     module only says whether they qualify; it never spends from them.
 *   - The Bark Vault pays through services/ark/send, which can pay a bitcoin
 *     address (a cooperative offboard) or a BOLT11 invoice. Both are one
 *     call, and this module makes it, with the amount the quote fixed.
 *   - A Strike or CoinOS account pays through its rail of services/lightningSwap,
 *     the same one that moves sats between wallets: a rail can only pay a
 *     BOLT11 invoice, so such a sale is always quoted on the Lightning route,
 *     with the account's own Lightning address as the refund target.
 *
 * Which rail the Bark Vault uses is a separate question from which rails
 * Flashnet offers. Flashnet's limits route does offer lightning:BTC to
 * tron:USDT (read 2026-12-11: exact_in, 1,200 sats up, about $114k notional
 * at most; its quote then carries a BOLT11 invoice as the deposit address).
 * But a quote on that route refuses a bitcoin address as the refund target
 * ("refundAddress must be a valid Lightning refund target", read the same
 * day) and takes a Lightning address instead. The Bark Vault has no Lightning
 * address of its own, and a refund is where Flashnet sends the sats if the
 * Tron leg fails after it has been paid, so sending them anywhere the user
 * does not own is not an option. So the user names a Lightning address they
 * control (see isLightningRefundTarget below for what Flashnet and the proxy
 * accept), prefilled from a signed-in Strike or CoinOS account and remembered
 * for next time. With one, the Bark Vault pays the quote's invoice over
 * Lightning; without one it deposits on chain, where the refund address is
 * the vault's own bitcoin address.
 *
 * Nothing here logs.
 */

import type { ChainAsset, ChainSwapPair } from '../chainSwap';
import { AmountOutOfRangeError } from '../chainSwap';
import { arkErrorText, arkNetworkFaultMessage, classifyArkNetworkFault } from '../ark/networkFault';
import type { ArkDestination, ArkSendFeeView, ArkSendResult } from '../ark/send';
import type { LightningSwapResult } from '../lightningSwap/types';
import { LIGHTNING_BTC_DEPOSIT, ONCHAIN_BTC_DEPOSIT, type PreparedBitcoinSale } from './sellConversion';

/**
 * The Ark send module, loaded when first needed rather than at import.
 *
 * It pulls in the Bark SDK's native module, which the Tron code and its tests
 * otherwise never touch. The pure functions here (rail, eligibility, limits)
 * must stay usable without a wallet open or a native binary present.
 */
const arkSend = () => require('../ark/send') as typeof import('../ark/send');

/**
 * The Lightning rails, loaded the same way: importing them registers every
 * provider, and the Ark one pulls in the native module.
 */
const lightningRails = () => require('../lightningSwap') as typeof import('../lightningSwap');

/** The wallets that can sell bitcoin: the three vaults and the two Lightning accounts. */
export type BitcoinSaleSource = 'hot' | 'cold' | 'ark' | 'strike' | 'coinos';

export const isBitcoinSaleSource = (wallet: string): wallet is BitcoinSaleSource =>
    wallet === 'hot' || wallet === 'cold' || wallet === 'ark' || wallet === 'strike' || wallet === 'coinos';

/**
 * The sources the swap runner pays itself, with the quote's invoice or
 * address. The on-chain vaults go through their own send screen instead.
 */
export type RunnerSaleSource = Extract<BitcoinSaleSource, 'ark' | 'strike' | 'coinos'>;

/** The accounts that pay a sale through their Lightning rail: Lightning only, one invoice, fee on top. */
export type LightningSaleSource = Extract<BitcoinSaleSource, 'strike' | 'coinos'>;

export const isLightningSaleSource = (source: BitcoinSaleSource): source is LightningSaleSource =>
    source === 'strike' || source === 'coinos';

/** The account as the messages name it. */
export const LIGHTNING_SALE_NAME: Readonly<Record<LightningSaleSource, string>> = { strike: 'Strike', coinos: 'CoinOS' };

/** How the Bark Vault pays the deposit. */
export type ArkDepositRail = 'lightning' | 'onchain';

/**
 * What Flashnet takes as the refund target on the Lightning route, checked
 * live against the quote route on 2026-12-11: a Lightning address (name@domain)
 * is accepted; an LNURL is refused as "not a valid Lightning refund target";
 * a BOLT11 invoice never reaches Flashnet, because our proxy only passes a
 * refund address of 10 to 200 characters from [A-Za-z0-9:_@.-], and an
 * invoice is longer. So the Bark Vault's own invoices cannot serve, and the
 * user names a Lightning address they control instead. That is where Flashnet
 * sends the sats back if the Tron leg fails after the vault has paid.
 *
 * The character set and length below are the proxy's rule, so a target that
 * passes here is one the quote request will carry.
 */
export const LIGHTNING_ADDRESS_RX = /^[A-Za-z0-9._-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const REFUND_TARGET_MIN_LENGTH = 10;
const REFUND_TARGET_MAX_LENGTH = 200;

/** A typed refund target as the quote would carry it: trimmed and lower case, or null when blank. */
export function normalizeLightningRefundTarget(value: string | null | undefined): string | null {
    const trimmed = (value ?? '').trim().toLowerCase();
    return trimmed.length > 0 ? trimmed : null;
}

/** Whether this is a Lightning address Flashnet and the proxy both accept as a refund target. */
export function isLightningRefundTarget(value: string | null | undefined): boolean {
    const target = normalizeLightningRefundTarget(value);
    return (
        target !== null &&
        target.length >= REFUND_TARGET_MIN_LENGTH &&
        target.length <= REFUND_TARGET_MAX_LENGTH &&
        LIGHTNING_ADDRESS_RX.test(target)
    );
}

/**
 * Which rail the Bark Vault should use.
 *
 * Lightning only when Flashnet offers the route AND there is a Lightning
 * refund target of the user's to give it; otherwise on chain, where the
 * refund address is the vault's own. See the module comment for why.
 */
export function chooseArkDepositRail(input: {
    readonly lightningOffered: boolean;
    readonly lightningRefundTarget?: string | null;
}): ArkDepositRail {
    return input.lightningOffered && isLightningRefundTarget(input.lightningRefundTarget) ? 'lightning' : 'onchain';
}

/** The asset a quote must be booked with for this source and rail. The Lightning accounts pay Lightning only. */
export function depositAssetForSale(source: BitcoinSaleSource, rail: ArkDepositRail = 'onchain'): ChainAsset {
    if (isLightningSaleSource(source)) return LIGHTNING_BTC_DEPOSIT;
    return source === 'ark' && rail === 'lightning' ? LIGHTNING_BTC_DEPOSIT : ONCHAIN_BTC_DEPOSIT;
}

/** The rail a prepared sale is paid over, read from the asset it was quoted with. */
export function railOfSale(prepared: Pick<PreparedBitcoinSale, 'deposit'>): ArkDepositRail {
    return prepared.deposit.network === 'lightning' ? 'lightning' : 'onchain';
}

export type SaleSourceBalance = {
    readonly source: BitcoinSaleSource;
    /** What the wallet can send right now, in sats. */
    readonly spendableSats: number;
};

/**
 * The sources that exist and hold enough for this sale.
 *
 * `amountSats` is what reaches Flashnet. Every source pays its fee on top of
 * that, and the fee is not known until the send is built, so a wallet holding
 * exactly the amount is left out: it cannot pay. The exact fee is checked
 * again against the balance where it is known.
 */
export function eligibleSaleSources(
    balances: readonly SaleSourceBalance[],
    amountSats: number,
): BitcoinSaleSource[] {
    if (!Number.isFinite(amountSats) || amountSats <= 0) return [];
    return balances.filter(b => Number.isFinite(b.spendableSats) && b.spendableSats > amountSats).map(b => b.source);
}

export type SaleAmountCheck =
    | { readonly ok: true }
    | { readonly ok: false; readonly code: 'EMPTY' }
    | { readonly ok: false; readonly code: 'BELOW_MINIMUM'; readonly minBtc: string }
    | { readonly ok: false; readonly code: 'ABOVE_MAXIMUM'; readonly maxBtc: string };

/**
 * The amount against the route's bounds, in bitcoin.
 *
 * The bounds are Flashnet's for the deposit asset the quote will use, from
 * getFlashnetPair, so a Lightning deposit is judged against the Lightning
 * route's floor (1,200 sats) and an on-chain one against its own (about
 * 6,200 sats at a 10 sat/vB reference rate, more when fees are higher).
 */
export function checkSaleAmount(amountBtc: string, pair: Pick<ChainSwapPair, 'min' | 'max'>): SaleAmountCheck {
    const amount = Number(amountBtc);
    if (!amountBtc || !Number.isFinite(amount) || amount <= 0) return { ok: false, code: 'EMPTY' };
    if (Number(pair.min) > amount) return { ok: false, code: 'BELOW_MINIMUM', minBtc: pair.min };
    if (Number(pair.max) < amount) return { ok: false, code: 'ABOVE_MAXIMUM', maxBtc: pair.max };
    return { ok: true };
}

/** The same check, thrown as the error the quote path would raise. */
export function assertSaleAmount(amountBtc: string, pair: Pick<ChainSwapPair, 'min' | 'max'>): void {
    const check = checkSaleAmount(amountBtc, pair);
    if (check.ok) return;
    if (check.code === 'BELOW_MINIMUM') throw new AmountOutOfRangeError(amountBtc, check.minBtc, undefined);
    if (check.code === 'ABOVE_MAXIMUM') throw new AmountOutOfRangeError(amountBtc, undefined, check.maxBtc);
    throw new AmountOutOfRangeError(amountBtc, pair.min, pair.max);
}

/**
 * Flashnet's own floor for a route, read from its refusal.
 *
 * The limits route states a minimum per source asset, but a quote can still
 * be refused below a higher floor that depends on the moment's fees: "Order
 * too small to fund execution gas ... the estimated minimum order size is
 * ~$41.34", or "Quoted output does not cover swap gas reimbursements". Those
 * are amount problems, not outages, so the screen should ask for a larger
 * amount. Returns the dollar figure Flashnet named, an empty string when it
 * named none, and null when the error is something else.
 */
export function saleTooSmallFloor(error: unknown): string | null {
    const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    if (!/too small|does not cover swap gas|gas reimbursement/i.test(message)) return null;
    const named = /\$\s?([0-9][0-9,]*(?:\.[0-9]+)?)/.exec(message);
    return named ? `$${named[1]}` : '';
}

/**
 * The deposit as something the Bark Vault can pay.
 *
 * A quote on the on-chain route must carry a bitcoin address, and one on the
 * Lightning route a BOLT11 invoice. Anything else is refused before any send
 * is attempted: the classification picks the SDK method, and the wrong one
 * would fail late or, worse, pay the wrong kind of thing.
 */
export function arkDestinationForSale(prepared: Pick<PreparedBitcoinSale, 'deposit' | 'depositAddress'>): ArkDestination {
    const dest = arkSend().classifyArkDestination(prepared.depositAddress);
    const expected = railOfSale(prepared) === 'lightning' ? 'ln-invoice' : 'onchain';
    if (dest.kind !== expected) {
        throw new Error(
            expected === 'ln-invoice'
                ? 'Flashnet gave a Lightning quote with no invoice to pay'
                : 'Flashnet gave an on-chain quote with no bitcoin address to pay',
        );
    }
    return dest;
}

export type ArkSaleDeps = {
    readonly estimate: (dest: ArkDestination, amountSats: number) => Promise<ArkSendFeeView>;
    readonly send: (dest: ArkDestination, amountSats: number) => Promise<ArkSendResult>;
    readonly now: () => number;
};

const DEFAULT_DEPS: ArkSaleDeps = {
    estimate: (dest, amountSats) => arkSend().estimateArkSendFee(dest, amountSats),
    send: (dest, amountSats) => arkSend().executeArkSend(dest, amountSats),
    now: () => Date.now(),
};

/**
 * What paying this sale from the Bark Vault costs.
 *
 * `grossAmountSats` is what leaves the vault: the deposit plus the fee, since
 * bark adds its fee on top and the recipient gets the amount asked for. That
 * is the figure to check against the spendable balance.
 */
export function estimateArkSaleFee(
    prepared: Pick<PreparedBitcoinSale, 'deposit' | 'depositAddress' | 'depositSats'>,
    deps: Pick<ArkSaleDeps, 'estimate'> = DEFAULT_DEPS,
): Promise<ArkSendFeeView> {
    return deps.estimate(arkDestinationForSale(prepared), prepared.depositSats);
}

/**
 * Pay the deposit from the Bark Vault.
 *
 * Exactly `depositSats`, to exactly the destination the quote named. A
 * Lightning deposit is refused once the quote has expired, because its
 * invoice dies with it. An on-chain one is not: Flashnet keeps the address
 * and takes a late deposit at the price of the moment, which the screen says
 * before this is called, and refusing here would only strand a user whose
 * round took a while.
 *
 * Errors pass through from the Ark send. One flagged indeterminate (see
 * services/ark/indeterminate) means the payment may have gone out, and the
 * caller must not describe the sats as safe or offer to pay again.
 */
export async function payBitcoinSaleFromArk(
    prepared: Pick<PreparedBitcoinSale, 'deposit' | 'depositAddress' | 'depositSats' | 'quote'>,
    deps: Pick<ArkSaleDeps, 'send' | 'now'> = DEFAULT_DEPS,
): Promise<ArkSendResult> {
    const dest = arkDestinationForSale(prepared);
    if (dest.kind === 'ln-invoice' && deps.now() >= prepared.quote.expiresAt.getTime()) {
        throw new Error('This quote has expired, and its invoice with it. Get a new quote.');
    }
    return deps.send(dest, prepared.depositSats);
}

/* ------------------------------------------------------------------ */
/* Paying from a Lightning account: Strike or CoinOS                   */
/* ------------------------------------------------------------------ */

export type LightningSaleDeps = {
    /** Whether the account's rail is connected and allowed here. */
    readonly available: () => boolean;
    /** Pay a BOLT11 invoice for exactly its amount; the rail's own result. */
    readonly pay: (bolt11: string, amountSats: number) => Promise<LightningSwapResult>;
    /** Sats to keep back for the rail's routing fee on top of the amount. */
    readonly feeReserve: (amountSats: number) => Promise<number>;
    readonly now: () => number;
};

/** Kept under its old name: the Strike path and its tests read it. */
export type StrikeSaleDeps = LightningSaleDeps;

/** The account's rail of services/lightningSwap, as the sale's dependencies. */
export function lightningSaleDeps(source: LightningSaleSource): LightningSaleDeps {
    const rail = () => lightningRails().getLightningSwapProvider(source);
    return {
        available: () => rail().isAvailable(),
        pay: (bolt11, amountSats) => rail().payInvoice(bolt11, amountSats),
        feeReserve: async amountSats => {
            const provider = rail();
            return provider.maxFeeReserve ? provider.maxFeeReserve(amountSats) : 0;
        },
        now: () => Date.now(),
    };
}

/** The quote's invoice, or a refusal: a Lightning account's sale is Lightning only, so anything else is a wrong quote. */
export function lightningInvoiceForSale(
    prepared: Pick<PreparedBitcoinSale, 'deposit' | 'depositAddress'>,
    source: LightningSaleSource = 'strike',
): string {
    const invoice = prepared.depositAddress.trim();
    if (railOfSale(prepared) !== 'lightning' || !/^lnbc/i.test(invoice)) {
        throw new Error(`Flashnet gave a quote with no Lightning invoice for ${LIGHTNING_SALE_NAME[source]} to pay`);
    }
    return invoice;
}

/** The Strike-named reading, kept for the Strike path. */
export const strikeInvoiceForSale = (prepared: Pick<PreparedBitcoinSale, 'deposit' | 'depositAddress'>): string =>
    lightningInvoiceForSale(prepared, 'strike');

/**
 * What a Lightning account's sale may cost on top of the deposit.
 *
 * Neither Strike nor CoinOS names its routing fee before it pays, so there
 * is no quote to show. This is the rail's own headroom figure, the one its
 * Max button keeps back (Strike's calibration and CoinOS's differ; each
 * rail owns its own), and the sale is refused when the deposit plus this
 * headroom exceeds the account's balance. Whatever the rail does not spend
 * stays in the account.
 */
export async function estimateLightningSaleReserve(
    prepared: Pick<PreparedBitcoinSale, 'depositSats'>,
    source: LightningSaleSource = 'strike',
    deps: Pick<LightningSaleDeps, 'feeReserve'> = lightningSaleDeps(source),
): Promise<{ reserveSats: number; grossAtMostSats: number }> {
    const reserveSats = Math.max(0, Math.ceil(await deps.feeReserve(prepared.depositSats)));
    return { reserveSats, grossAtMostSats: prepared.depositSats + reserveSats };
}

/** The Strike-named estimate, kept for the Strike path. */
export const estimateStrikeSaleReserve = (
    prepared: Pick<PreparedBitcoinSale, 'depositSats'>,
    deps?: Pick<LightningSaleDeps, 'feeReserve'>,
): Promise<{ reserveSats: number; grossAtMostSats: number }> => estimateLightningSaleReserve(prepared, 'strike', deps);

/**
 * Pay the deposit from a Lightning account.
 *
 * The quote's invoice carries the exact amount, and the rail pays what the
 * invoice says. Refused once the quote has expired, because the invoice dies
 * with it, and when the account is not connected, before anything is asked
 * of it.
 *
 * Errors pass through from the rail. A PaymentPendingError means the rail
 * took the payment but could not say whether it settled; the caller must
 * treat that as unknown, never as a failure, and never pay again.
 */
export async function payBitcoinSaleFromLightningAccount(
    prepared: Pick<PreparedBitcoinSale, 'deposit' | 'depositAddress' | 'depositSats' | 'quote'>,
    source: LightningSaleSource,
    deps: Pick<LightningSaleDeps, 'available' | 'pay' | 'now'> = lightningSaleDeps(source),
): Promise<{ id: string; feeSats: number | null }> {
    const invoice = lightningInvoiceForSale(prepared, source);
    if (!deps.available()) {
        throw new Error(`${LIGHTNING_SALE_NAME[source]} is not connected on this phone, so nothing was paid.`);
    }
    if (deps.now() >= prepared.quote.expiresAt.getTime()) {
        throw new Error('This quote has expired, and its invoice with it. Get a new quote.');
    }
    const paid = await deps.pay(invoice, prepared.depositSats);
    return { id: paid.id, feeSats: typeof paid.feeSats === 'number' ? paid.feeSats : null };
}

/** The Strike-named payment, kept for the Strike path. */
export const payBitcoinSaleFromStrike = (
    prepared: Pick<PreparedBitcoinSale, 'deposit' | 'depositAddress' | 'depositSats' | 'quote'>,
    deps?: Pick<LightningSaleDeps, 'available' | 'pay' | 'now'>,
): Promise<{ id: string; feeSats: number | null }> => payBitcoinSaleFromLightningAccount(prepared, 'strike', deps);

/** Whether a payment error says the rail took the payment but cannot confirm it (see lightningSwap/types). */
export const isSalePaymentPending = (error: unknown): boolean =>
    !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'PaymentPendingError';

/**
 * A refund target from an account the app is signed in to: the Strike handle
 * first, then the CoinOS username. Both receive on their own Lightning
 * address, so a refund lands in a wallet the user already has.
 */
export function lightningRefundPrefill(accounts: {
    readonly strikeUsername?: string | null;
    readonly coinosUsername?: string | null;
}): string | null {
    const strike = (accounts.strikeUsername ?? '').trim();
    if (strike) {
        const target = `${strike}@strike.me`;
        if (isLightningRefundTarget(target)) return normalizeLightningRefundTarget(target);
    }
    const coinos = (accounts.coinosUsername ?? '').trim();
    if (coinos) {
        const target = `${coinos}@coinos.io`;
        if (isLightningRefundTarget(target)) return normalizeLightningRefundTarget(target);
    }
    return null;
}

/**
 * The Lightning refund target to offer before the user types anything: the
 * one remembered from the last sale, else the signed-in account's address,
 * else null. Null is what keeps the Bark Vault on the on-chain rail (see
 * chooseArkDepositRail), so a sale never goes over Lightning without a
 * refund target the user controls.
 */
export function knownLightningRefundTarget(input: {
    readonly remembered?: string | null;
    readonly prefill?: string | null;
}): string | null {
    if (isLightningRefundTarget(input.remembered)) return normalizeLightningRefundTarget(input.remembered);
    if (isLightningRefundTarget(input.prefill)) return normalizeLightningRefundTarget(input.prefill);
    return null;
}

/**
 * Why the Bark Vault could not price a sale, as far as its error says.
 *
 * The SDK's refusals are recognised by wording, the same way looksLikeConnectionLoss
 * does, because a BarkError carries its detail in `message` alone:
 *
 *   - 'not_enough': the vault cannot cover the amount plus its fee (an
 *     insufficient-funds or dust refusal).
 *   - 'exit_in_progress': the app's own guard, which refuses any send while
 *     an exit to the bitcoin network runs.
 *   - 'unsupported_destination': the SDK or the app refused the address
 *     Flashnet gave as the deposit.
 *   - 'network': the Ark server or the chain source could not be reached;
 *     `detail` holds the app's usual sentence for that fault.
 *   - 'unknown': anything else; the raw text is still returned for the log.
 *
 * Pure: endpoints are a parameter so this stays free of the native binding.
 */
export type ArkFeeFailure = {
    readonly kind: 'not_enough' | 'exit_in_progress' | 'unsupported_destination' | 'network' | 'unknown';
    /** The app's sentence for a network fault, else null. */
    readonly detail: string | null;
    /** The error's own text, for the log. */
    readonly raw: string;
};

const NOT_ENOUGH_RX = /insufficient|not enough|below dust|dust limit/i;
const EXIT_IN_PROGRESS_RX = /exit in progress|exit is in progress|emergency exit/i;
const UNSUPPORTED_DESTINATION_RX =
    /unsupported|invalid address|invalid ark address|network ?mismatch|could not parse|unparse|malformed|payment ?method ?parsing|cannot estimate|unknown destination/i;

export function classifyArkFeeFailure(
    error: unknown,
    endpoints: { chainUrls?: readonly string[]; arkUrl?: string | null } = {},
): ArkFeeFailure {
    const raw = arkErrorText(error);
    if (EXIT_IN_PROGRESS_RX.test(raw)) return { kind: 'exit_in_progress', detail: null, raw };
    if (NOT_ENOUGH_RX.test(raw)) return { kind: 'not_enough', detail: null, raw };
    if (UNSUPPORTED_DESTINATION_RX.test(raw)) return { kind: 'unsupported_destination', detail: null, raw };
    const fault = arkNetworkFaultMessage(classifyArkNetworkFault(error, endpoints));
    if (fault) return { kind: 'network', detail: fault, raw };
    return { kind: 'unknown', detail: null, raw };
}

