/**
 * A USDT swap from the moment the user confirms it to its end, kept outside
 * any screen.
 *
 * A screen can close, and the app can be killed, while the deposit is being
 * sent. The deposit is a signed Tron transfer that may still land after that,
 * so the swap is written down before anything is signed, and every transfer is
 * recorded before it is posted (the onSubmit of payUsdtConversion). From that
 * record:
 *   - no new swap starts while a deposit could still land;
 *   - after a restart, the recorded transfers are settled against the chain
 *     before anything else is shown or offered, as the terminal harness's
 *     `follow` does;
 *   - once the deposit is in a block, the order is followed until it ends,
 *     from whichever screen opens it.
 *
 * The record store is passed in, so this runs under test with a plain object
 * and in the app with the persisted store (stores/usdtSwapStore.ts). The same
 * goes for the conversion calls.
 *
 * Nothing here logs.
 */

import type { ChainSwapOrder, ChainSwapPollResult, ChainSwapStall } from '../chainSwap';
import { isTerminal, requireChainSwapProvider } from '../chainSwap';
import { isArkSendIndeterminate } from '../ark/indeterminate';
import type { ArkSendResult } from '../ark/send';
import type { PreparedBitcoinSale } from './sellConversion';
import {
    type ArkDepositRail,
    type BitcoinSaleSource,
    type RunnerSaleSource,
    isSalePaymentPending,
    payBitcoinSaleFromArk,
    payBitcoinSaleFromLightningAccount,
    payBitcoinSaleFromStrike,
    railOfSale,
} from './sellSource';
import {
    type FollowUsdtConversionOptions,
    type PreparedUsdtConversion,
    type UsdtConversionPayment,
    followUsdtConversion,
    payUsdtConversion,
} from './conversion';
import {
    type SendingAccount,
    type TronSendRemedy,
    type UsdtTransferFate,
    TronSendError,
    awaitUsdtTransferOutcome,
} from './send';
import type { UsdtTransferSigner } from './transaction';

export type UsdtSwapPhase =
    /** Signing and sending the deposit, in this app session. */
    | 'sending'
    /** Reading the chain to learn whether an interrupted send went out. */
    | 'checking'
    /** The send's outcome could not be read. Nothing new is sent until it is. */
    | 'unconfirmed'
    /** The deposit is in a block, and the order is being followed. */
    | 'following'
    /** The order ended: settled, refunded, expired or failed. */
    | 'finished'
    /** The deposit did not go out, so no USDT moved. */
    | 'not_sent';

/** A ChainSwapOrder with its dates as epoch milliseconds, so it survives JSON. */
export type StoredSwapOrder = Omit<ChainSwapOrder, 'createdAt' | 'expiresAt' | 'statusChangedAt'> & {
    readonly createdAtMs: number;
    readonly expiresAtMs: number;
    readonly statusChangedAtMs: number;
};

export type UsdtSwapTransfer = { readonly txID: string; readonly expirationMs: number };

/**
 * A sale of bitcoin, as the record keeps it.
 *
 * Present only on a swap that sells bitcoin for USDT; its absence means the
 * record is a USDT deposit as before, so swaps stored by earlier builds read
 * unchanged. On a sale `quote.depositAmount` is bitcoin and `settleAmount` is
 * USDT, the reverse of a deposit.
 */
export type UsdtSaleDetails = {
    /**
     * The wallet that pays: the Bark Vault through the Ark send, a Strike
     * account through its Lightning rail, or the Hot or Cold Vault through its
     * own send screens, which hand the sale over once the transaction is out.
     */
    readonly source: BitcoinSaleSource;
    /** How the Bark Vault paid: a BOLT11 invoice, or a bitcoin address. */
    readonly rail: ArkDepositRail;
    /** Exactly what Flashnet was to receive, in sats. */
    readonly depositSats: number;
    /** The bitcoin, as a decimal string, to quote again from. */
    readonly amountBtc: string;
    /** What the Bark Vault charged, once the send returned. */
    readonly feeSats: number | null;
    /**
     * The Ark send's own id once it returned: a txid on chain, a payment hash
     * or the invoice over Lightning. Null until then, which after a restart
     * means the app stopped before the send answered.
     */
    readonly sendId: string | null;
};

/** The wallet of this app the user picked to receive the bitcoin from a swap. */
export type UsdtSwapPayout = 'ark' | 'coinos' | 'hot' | 'cold';

export type UsdtSwapRecord = {
    /** The quote's id, which names the swap for its whole life. */
    readonly id: string;
    readonly phase: UsdtSwapPhase;
    readonly startedAtMs: number;
    readonly updatedAtMs: number;
    /** What the user asked for, to show and to quote again from. */
    readonly request: {
        /** The USDT amount they entered; unused when the invoice set the amount. */
        readonly usdtAmount: string;
        /** The destination as they entered it, before classification. */
        readonly destination: string;
        /**
         * The wallet of this app the destination came from, when the user
         * picked one rather than pasting. The screens read it to say what
         * that wallet needs of them while the bitcoin is on its way.
         */
        readonly payout?: UsdtSwapPayout;
    };
    /** What the confirmed quote said. Amounts are decimal strings. */
    readonly quote: {
        readonly depositAmount: string;
        /** In bitcoin. */
        readonly settleAmount: string;
        readonly settleAmountIsFirm: boolean;
        readonly minSettleAmount: string | null;
    };
    readonly order: StoredSwapOrder;
    /** Every deposit transfer signed for this swap, oldest first, recorded before it was posted. */
    readonly transfers: readonly UsdtSwapTransfer[];
    readonly stall: ChainSwapStall;
    /** Set when this swap sells bitcoin from the Bark Vault. */
    readonly sale?: UsdtSaleDetails;
    /** Why the deposit did not go out, or why that is not known. Safe to show. */
    readonly sendError?: {
        readonly code: string;
        readonly message: string;
        readonly remedy: TronSendRemedy;
        /**
         * The transfer that reached a block and failed there. Nothing moved,
         * but it is on the chain, and support will ask for it.
         */
        readonly txID?: string;
    };
    /** The last failure to read the order while following it. Safe to show. */
    readonly followError?: string;
};

export type UsdtSwapRecordStore = {
    readonly get: () => UsdtSwapRecord | null;
    readonly set: (record: UsdtSwapRecord | null) => void;
};

export type UsdtSwapRunnerDeps = {
    readonly pay: (payment: UsdtConversionPayment) => Promise<ChainSwapOrder>;
    readonly follow: (order: ChainSwapOrder, options: FollowUsdtConversionOptions) => Promise<ChainSwapPollResult>;
    readonly settleTransfer: (txID: string, expirationMs: number) => Promise<UsdtTransferFate>;
    /** Pay a sale's deposit from the Bark Vault. */
    readonly payArkSale: (prepared: PreparedBitcoinSale) => Promise<ArkSendResult>;
    /** Pay a sale's deposit, a Lightning invoice, from the Strike account. */
    readonly payStrikeSale: (prepared: PreparedBitcoinSale) => Promise<{ id: string; feeSats: number | null }>;
    /** The same from the CoinOS account. */
    readonly payCoinosSale: (prepared: PreparedBitcoinSale) => Promise<{ id: string; feeSats: number | null }>;
    /** Read an order once, to learn whether Flashnet has seen a deposit. */
    readonly readOrder: (order: ChainSwapOrder) => Promise<ChainSwapPollResult>;
    readonly now: () => number;
};

const DEFAULT_DEPS: UsdtSwapRunnerDeps = {
    pay: payment => payUsdtConversion(payment),
    follow: (order, options) => followUsdtConversion(order, options),
    settleTransfer: (txID, expirationMs) => awaitUsdtTransferOutcome(txID, expirationMs),
    payArkSale: prepared => payBitcoinSaleFromArk(prepared),
    payStrikeSale: prepared => payBitcoinSaleFromStrike(prepared),
    payCoinosSale: prepared => payBitcoinSaleFromLightningAccount(prepared, 'coinos'),
    readOrder: order => requireChainSwapProvider('flashnet').pollShift(order),
    now: () => Date.now(),
};

/**
 * How long after a quote lapses a sale with no send id waits for Flashnet to
 * report a deposit before it is written off as not sent.
 *
 * Only reached when the app stopped before the Ark send answered. An on-chain
 * offboard is broadcast by the Ark server in a round, which can run after the
 * two-minute quote ends, and Flashnet takes a late deposit at the price of
 * the moment, so this leaves room for one. A Lightning payment either settled
 * within the invoice's life or was refunded, so for it this is generous.
 */
export const SALE_NOT_SEEN_GRACE_MS = 15 * 60_000;

export type UsdtSwapStart = {
    readonly prepared: Extract<PreparedUsdtConversion, { ready: true }>;
    readonly account: SendingAccount;
    readonly sign: UsdtTransferSigner;
    readonly request: UsdtSwapRecord['request'];
};

export type UsdtSaleStart = {
    readonly prepared: PreparedBitcoinSale;
    /** Which wallet pays. The Bark Vault when not said, as the first sales were. */
    readonly source?: RunnerSaleSource;
    /** What the wallet said the send would cost, for the record; null when it only says so once paid. */
    readonly feeSats: number | null;
    readonly request: UsdtSwapRecord['request'];
};

/** A sale the Hot or Cold Vault has already paid through its own send. */
export type UsdtVaultSaleStart = {
    readonly prepared: PreparedBitcoinSale;
    readonly source: Extract<BitcoinSaleSource, 'hot' | 'cold'>;
    /** The transaction that pays the deposit, as broadcast. */
    readonly txID: string;
    /** The miner fee it paid, in sats, when known. */
    readonly feeSats: number | null;
    readonly request: UsdtSwapRecord['request'];
};

export type UsdtSwapRunner = {
    /** Whether a new swap may start: not while a deposit could still land, or an order is being followed. */
    canStart(): boolean;
    /**
     * Record the swap, then pay its deposit and follow the order. Returns once
     * the record is written, before anything is signed; the rest runs on and
     * reports through the record. Throws when a swap is already under way.
     */
    start(input: UsdtSwapStart): void;
    /**
     * The same for a sale of bitcoin from the Bark Vault or a Strike account:
     * record it, pay the quote's deposit through that wallet, then follow the
     * order.
     */
    startSale(input: UsdtSaleStart): void;
    /**
     * Record a sale the Hot or Cold Vault has just paid through its own send,
     * and follow its order. The vault send broadcast the deposit before the
     * runner heard of it, so the record starts at "following", with the
     * transaction as the deposit id. Throws when a swap is already under way.
     */
    startVaultSale(input: UsdtVaultSaleStart): void;
    /** Carry on with the recorded swap: settle an interrupted send, or follow the order. */
    resume(): void;
    /**
     * Forget the recorded swap, when that is safe: once it has ended, when
     * nothing was sent, or once its deposit is in a block and only the
     * following would stop. Returns whether it was forgotten.
     */
    dismiss(): boolean;
};

const NOTHING_MOVED = 'The deposit did not go out, so no USDT moved.';

/** The wallet a sale pays from, as its messages name it. */
const saleWallet = (source: BitcoinSaleSource): string =>
    source === 'strike'
        ? 'Strike account'
        : source === 'coinos'
          ? 'CoinOS account'
          : source === 'hot'
            ? 'Hot Vault'
            : source === 'cold'
              ? 'Cold Vault'
              : 'Bark Vault';

const unknownCode = (source: BitcoinSaleSource): string =>
    source === 'strike'
        ? 'STRIKE_SEND_UNKNOWN'
        : source === 'coinos'
          ? 'COINOS_SEND_UNKNOWN'
          : source === 'ark'
            ? 'ARK_SEND_UNKNOWN'
            : 'VAULT_SEND_UNKNOWN';

const failedCode = (source: RunnerSaleSource): string =>
    source === 'strike' ? 'STRIKE_SEND_FAILED' : source === 'coinos' ? 'COINOS_SEND_FAILED' : 'ARK_SEND_FAILED';

const saleUnconfirmed = (source: BitcoinSaleSource): string =>
    `Could not confirm whether your ${saleWallet(source)} paid this swap. It may have, so do not sell this bitcoin again until this is settled. Check again once you are online.`;

const saleNotSeen = (source: BitcoinSaleSource): string =>
    `Flashnet did not receive bitcoin for this swap while the quote held. If your ${saleWallet(source)} balance went down, the swap may still complete at Flashnet later: keep the reference.`;

const UNCONFIRMED =
    'Could not confirm whether your deposit went out. It may still land, so do not swap this USDT again until this is settled. Check again once you are online.';

export const toStoredOrder = (order: ChainSwapOrder): StoredSwapOrder => {
    const { createdAt, expiresAt, statusChangedAt, ...rest } = order;
    return {
        ...rest,
        createdAtMs: createdAt.getTime(),
        expiresAtMs: expiresAt.getTime(),
        statusChangedAtMs: statusChangedAt.getTime(),
    };
};

export const fromStoredOrder = (stored: StoredSwapOrder): ChainSwapOrder => {
    const { createdAtMs, expiresAtMs, statusChangedAtMs, ...rest } = stored;
    return {
        ...rest,
        createdAt: new Date(createdAtMs),
        expiresAt: new Date(expiresAtMs),
        statusChangedAt: new Date(statusChangedAtMs),
    };
};

/** A swap in one of these phases may be replaced by a new one. */
const ENDED: readonly UsdtSwapPhase[] = ['finished', 'not_sent'];

/** A swap in one of these may be forgotten: nothing it signed can still land. */
const DISMISSABLE: readonly UsdtSwapPhase[] = ['finished', 'not_sent', 'following'];

/** Why the send failed, as the record keeps it. */
function sendFailure(error: unknown, signed: boolean): Pick<UsdtSwapRecord, 'phase' | 'sendError'> {
    // The send module has settled these against the backend or the chain:
    // nothing moved, and its message says what to do.
    if (error instanceof TronSendError && !error.indeterminate) {
        const txID = error.code === 'FAILED_ON_CHAIN' ? error.detail.txID : undefined;
        if (txID) {
            // The reference outlives the record: a user who taps Try again
            // drops the record, and this is what the chain can be asked about.
            console.warn(`[USDT swap] deposit failed on chain: ${error.detail.reason ?? 'FAILED'} ${txID}`);
        }
        return {
            phase: 'not_sent',
            sendError: { code: error.code, message: error.message, remedy: error.remedy, ...(txID ? { txID } : {}) },
        };
    }
    // An indeterminate send, or anything unexpected once a transfer was
    // signed: that transfer may be on its way to a block.
    if (error instanceof TronSendError || signed) {
        return {
            phase: 'unconfirmed',
            sendError: {
                code: error instanceof TronSendError ? error.code : 'OUTCOME_UNKNOWN',
                message: UNCONFIRMED,
                remedy: 'check_status',
            },
        };
    }
    return {
        phase: 'not_sent',
        sendError: { code: 'NOT_SENT', message: 'The deposit could not be prepared. Nothing was sent.', remedy: 'none' },
    };
}

function followErrorMessage(error: unknown): string {
    return error instanceof Error && error.name === 'VenueUnavailableError'
        ? 'Flashnet is not answering right now. The swap carries on without the app.'
        : 'Could not read this swap from Flashnet. The swap carries on without the app.';
}

export function createUsdtSwapRunner(
    store: UsdtSwapRecordStore,
    deps: UsdtSwapRunnerDeps = DEFAULT_DEPS,
): UsdtSwapRunner {
    /** A send or a check is running. Either may learn that a transfer is out. */
    let sending = false;
    /** The swap whose order is being followed, and how to stop it. */
    let following: { id: string; abort: AbortController } | null = null;

    /** Update the record, unless it was dismissed or replaced while the work ran. */
    const patch = (id: string, change: Partial<UsdtSwapRecord>) => {
        const record = store.get();
        if (!record || record.id !== id) return;
        store.set({ ...record, ...change, updatedAtMs: deps.now() });
    };

    const canStart = () => {
        const record = store.get();
        return !sending && (!record || ENDED.includes(record.phase));
    };

    /** Pay a sale from its wallet. Its outcome is the wallet's own answer, not a chain read. */
    async function sendSale(id: string, input: UsdtSaleStart): Promise<void> {
        const source = input.source ?? 'ark';
        try {
            const paid =
                source === 'strike'
                    ? await deps.payStrikeSale(input.prepared)
                    : source === 'coinos'
                      ? await deps.payCoinosSale(input.prepared)
                      : await deps.payArkSale(input.prepared);
            const record = store.get();
            if (!record || record.id !== id || !record.sale) return;
            // The wallet's send returned, so the deposit is on its way. Flashnet
            // shows no order until it sees it, so the stall clock starts here,
            // keyed on the send's id as the deposit id (see pollShift).
            const sendId = paid.id || null;
            patch(id, {
                phase: 'following',
                order: {
                    ...record.order,
                    ...(sendId ? { depositTxId: sendId } : {}),
                    statusChangedAtMs: deps.now(),
                },
                sale: { ...record.sale, sendId, feeSats: paid.feeSats },
                sendError: undefined,
            });
        } catch (error) {
            const message = error instanceof Error && error.message ? error.message : '';
            if (isArkSendIndeterminate(error) || isSalePaymentPending(error)) {
                // The payment may still be in flight: the Ark send could not
                // tell, or the account took it and cannot confirm it. Nothing is
                // offered that could pay twice until Flashnet, or the user,
                // settles it.
                patch(id, {
                    phase: 'unconfirmed',
                    sendError: { code: unknownCode(source), message: message || saleUnconfirmed(source), remedy: 'check_status' },
                });
                return;
            }
            // The wallet settled it: a refused or refunded payment, and the
            // sats are still there. Its message says what happened.
            patch(id, {
                phase: 'not_sent',
                sendError: {
                    code: failedCode(source),
                    message: message || `The ${saleWallet(source)} did not pay. Nothing was sent.`,
                    remedy: 'retry',
                },
            });
        }
    }

    /**
     * Settle a sale interrupted before the wallet's send answered.
     *
     * There is no chain to read as `check` does for a Tron transfer: an Ark
     * or Strike payment's receipt is the send's own answer, which was lost
     * with the process. Flashnet is the next best witness, since it reports an order
     * the moment it sees the deposit. Until it does, and the quote plus a
     * grace has lapsed, the outcome stays unconfirmed and no new swap starts.
     */
    async function checkSale(id: string): Promise<void> {
        const record = store.get();
        if (!record || record.id !== id || !record.sale) return;
        if (record.sale.sendId) {
            // The send answered before the app stopped: the deposit is out.
            patch(id, { phase: 'following', sendError: undefined });
            return;
        }
        patch(id, { phase: 'checking' });
        try {
            const { order } = await deps.readOrder(fromStoredOrder(record.order));
            const seen = order.status !== 'awaiting_deposit' || order.depositTxId !== undefined;
            if (seen) {
                patch(id, { phase: 'following', order: toStoredOrder(order), sendError: undefined });
                return;
            }
            if (deps.now() > record.order.expiresAtMs + SALE_NOT_SEEN_GRACE_MS) {
                patch(id, {
                    phase: 'not_sent',
                    sendError: { code: 'NOT_SEEN', message: saleNotSeen(record.sale.source), remedy: 'retry' },
                });
                return;
            }
            patch(id, {
                phase: 'unconfirmed',
                sendError: { code: unknownCode(record.sale.source), message: saleUnconfirmed(record.sale.source), remedy: 'check_status' },
            });
        } catch {
            patch(id, {
                phase: 'unconfirmed',
                sendError: { code: unknownCode(record.sale.source), message: saleUnconfirmed(record.sale.source), remedy: 'check_status' },
            });
        }
    }

    async function send(id: string, input: UsdtSwapStart): Promise<void> {
        try {
            const paid = await deps.pay({
                order: input.prepared.order,
                account: input.account,
                sign: input.sign,
                onSubmit: transfer => {
                    const record = store.get();
                    if (!record || record.id !== id) return;
                    patch(id, { transfers: [...record.transfers, { txID: transfer.txID, expirationMs: transfer.expirationMs }] });
                },
            });
            patch(id, { phase: 'following', order: toStoredOrder(paid), sendError: undefined });
        } catch (error) {
            const signed = (store.get()?.transfers.length ?? 0) > 0;
            patch(id, sendFailure(error, signed));
        }
    }

    /** Settle an interrupted send from the chain: newest transfer first, as only one can have landed. */
    async function check(id: string): Promise<void> {
        const record = store.get();
        if (!record || record.id !== id) return;
        patch(id, { phase: 'checking' });
        try {
            for (const transfer of [...record.transfers].reverse()) {
                const fate = await deps.settleTransfer(transfer.txID, transfer.expirationMs);
                if (fate.status === 'succeeded') {
                    // Its clock restarts at the landing, as payUsdtConversion's does.
                    const order = { ...record.order, depositTxId: transfer.txID, statusChangedAtMs: deps.now() };
                    patch(id, { phase: 'following', order, sendError: undefined });
                    return;
                }
            }
            const message = record.transfers.length > 0 ? NOTHING_MOVED : 'Nothing was sent.';
            patch(id, { phase: 'not_sent', sendError: { code: 'NOT_SENT', message, remedy: 'retry' } });
        } catch (error) {
            patch(id, {
                phase: 'unconfirmed',
                sendError: {
                    code: error instanceof TronSendError ? error.code : 'OUTCOME_UNKNOWN',
                    message: UNCONFIRMED,
                    remedy: 'check_status',
                },
            });
        }
    }

    async function follow(id: string): Promise<void> {
        const record = store.get();
        if (!record || record.id !== id || record.phase !== 'following' || following?.id === id) return;
        const abort = new AbortController();
        following = { id, abort };
        try {
            const result = await deps.follow(fromStoredOrder(record.order), {
                signal: abort.signal,
                onUpdate: ({ order, stall }) => patch(id, { order: toStoredOrder(order), stall, followError: undefined }),
            });
            if (isTerminal(result.order.status)) {
                patch(id, { phase: 'finished', order: toStoredOrder(result.order), stall: 'none', followError: undefined });
            }
        } catch (error) {
            patch(id, { followError: followErrorMessage(error) });
        } finally {
            if (following?.abort === abort) following = null;
        }
    }

    /** Send or check, then follow. Errors are recorded where they happen, never thrown from here. */
    function runToEnd(id: string, first: () => Promise<void>): void {
        sending = true;
        void first()
            .finally(() => {
                sending = false;
            })
            .then(() => follow(id))
            .catch(() => undefined);
    }

    return {
        canStart,

        start(input) {
            if (!canStart()) {
                throw new Error('A swap is already under way');
            }
            const { prepared, request } = input;
            const now = deps.now();
            const id = prepared.quote.id;
            store.set({
                id,
                phase: 'sending',
                startedAtMs: now,
                updatedAtMs: now,
                request,
                quote: {
                    depositAmount: prepared.quote.depositAmount,
                    settleAmount: prepared.quote.settleAmount,
                    // Absent means committed, per the quote contract.
                    settleAmountIsFirm: prepared.quote.settleAmountIsFirm !== false,
                    minSettleAmount: prepared.quote.minSettleAmount ?? null,
                },
                order: toStoredOrder(prepared.order),
                transfers: [],
                stall: 'none',
            });
            runToEnd(id, () => send(id, input));
        },

        startSale(input) {
            if (!canStart()) {
                throw new Error('A swap is already under way');
            }
            const { prepared, request } = input;
            const now = deps.now();
            const id = prepared.quote.id;
            store.set({
                id,
                phase: 'sending',
                startedAtMs: now,
                updatedAtMs: now,
                request,
                quote: {
                    depositAmount: prepared.quote.depositAmount,
                    settleAmount: prepared.quote.settleAmount,
                    settleAmountIsFirm: prepared.quote.settleAmountIsFirm !== false,
                    minSettleAmount: prepared.quote.minSettleAmount ?? null,
                },
                order: toStoredOrder(prepared.order),
                transfers: [],
                stall: 'none',
                sale: {
                    source: input.source ?? 'ark',
                    rail: railOfSale(prepared),
                    depositSats: prepared.depositSats,
                    amountBtc: prepared.depositAmount,
                    feeSats: input.feeSats,
                    sendId: null,
                },
            });
            runToEnd(id, () => sendSale(id, input));
        },

        startVaultSale(input) {
            if (!canStart()) {
                throw new Error('A swap is already under way');
            }
            const { prepared, request, txID } = input;
            const now = deps.now();
            const id = prepared.quote.id;
            store.set({
                id,
                phase: 'following',
                startedAtMs: now,
                updatedAtMs: now,
                request,
                quote: {
                    depositAmount: prepared.quote.depositAmount,
                    settleAmount: prepared.quote.settleAmount,
                    settleAmountIsFirm: prepared.quote.settleAmountIsFirm !== false,
                    minSettleAmount: prepared.quote.minSettleAmount ?? null,
                },
                // The transaction is the deposit, and the stall clock starts
                // at its broadcast, as sendSale's does at the wallet's answer.
                order: { ...toStoredOrder(prepared.order), depositTxId: txID, statusChangedAtMs: now },
                transfers: [],
                stall: 'none',
                sale: {
                    source: input.source,
                    rail: railOfSale(prepared),
                    depositSats: prepared.depositSats,
                    amountBtc: prepared.depositAmount,
                    feeSats: input.feeSats,
                    sendId: txID,
                },
            });
            void follow(id).catch(() => undefined);
        },

        resume() {
            const record = store.get();
            if (!record || sending) return;
            if (record.phase === 'sending' || record.phase === 'checking' || record.phase === 'unconfirmed') {
                // Not sending in this session, so the app stopped mid-send or
                // the outcome was unreadable. The chain decides what happened,
                // or Flashnet does for a sale paid from the Bark Vault.
                runToEnd(record.id, () => (record.sale ? checkSale(record.id) : check(record.id)));
            } else if (record.phase === 'following') {
                void follow(record.id).catch(() => undefined);
            }
        },

        dismiss() {
            const record = store.get();
            if (!record) return true;
            if (sending || !DISMISSABLE.includes(record.phase)) return false;
            if (following?.id === record.id) following.abort.abort();
            store.set(null);
            return true;
        },
    };
}
