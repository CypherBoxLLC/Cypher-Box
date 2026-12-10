/**
 * A plain USDT send from the moment the user confirms it to its end, kept
 * outside any screen.
 *
 * A screen can close, and the app can be killed, while a transfer is being
 * sent. That transfer is signed and may still reach a block afterwards, so the
 * send is written down before anything is signed, and every transfer is
 * recorded before it is posted (the onSubmit of sendUsdt). From that record:
 *   - no new send starts while a transfer could still land, which is what
 *     stops the same USDT going twice;
 *   - after a restart, the recorded transfers are settled against the chain
 *     before anything else is shown or offered.
 *
 * A send is two transfers when the sender pays the network fee in USDT: the
 * fee, to our fee address, and then the send itself, which names the fee it
 * rides on. The fee is waited for until it is in a block before the send is
 * signed, and once landed it is kept as a credit: a send that then fails, or
 * is never settled, leaves the credit in place, and the next send from the
 * same address rides on it instead of paying again. Only a send that lands
 * spends it. The one case that forgets a credit early is the backend saying
 * it has no such fee on record (FEE_REQUIRED), where paying again is the
 * only way forward.
 *
 * The swap runner's smaller twin: a send ends when its transfer is in a block,
 * where a swap carries on into an order to follow. The rules about what may be
 * said are the same and matter as much. Nothing is ever described as not sent
 * unless the chain or the backend settled that.
 *
 * The record store is passed in, so this runs under test with a plain object
 * and in the app with the persisted store (stores/usdtSendStore.ts).
 *
 * Nothing here logs.
 */

import {
    type SendingAccount,
    type SubmittedTransfer,
    type TronSendRemedy,
    type UsdtSendParams,
    type UsdtSendReceipt,
    type UsdtTransferFate,
    TronSendError,
    awaitUsdtTransferOutcome,
    confirmUsdtTransfer,
    sendUsdt,
} from './send';
import type { UsdtTransferSigner } from './transaction';

export type UsdtSendPhase =
    /** Signing, posting and waiting on the fee transfer, in this app session. */
    | 'paying_fee'
    /** Signing and posting the transfer, in this app session. */
    | 'sending'
    /** Reading the chain to learn whether an interrupted send went out. */
    | 'checking'
    /** The outcome could not be read. Nothing new is sent until it is. */
    | 'unconfirmed'
    /** The transfer is in a block and the USDT arrived. */
    | 'sent'
    /** The transfer did not go out, so no USDT moved. */
    | 'not_sent';

/** Which of a send's transfers one is: the fee, or the send it pays for. */
export type UsdtSendLeg = 'fee' | 'send';

export type UsdtSendTransfer = { readonly txID: string; readonly expirationMs: number; readonly leg: UsdtSendLeg };

/**
 * A network fee this wallet paid for a send that did not go out. The next
 * send from `from` names it instead of paying again. Nothing secret.
 */
export type UsdtSendCredit = {
    /** The fee transfer, in a block. */
    readonly txID: string;
    /** The Tron address that paid it, which is the only one that may use it. */
    readonly from: string;
    /** The fee in USDT, and where it went, for display. */
    readonly amount: string;
    readonly address: string;
    readonly paidAtMs: number;
};

/** The fee a send pays, as it was planned when the send started. */
export type UsdtSendFee = {
    /** In USDT, as a decimal string. */
    readonly amount: string;
    /** The same in USDT's smallest unit. */
    readonly amountUnits: string;
    /** Our fee address, base58. */
    readonly address: string;
};

export type UsdtSendRecord = {
    readonly id: string;
    readonly phase: UsdtSendPhase;
    readonly startedAtMs: number;
    readonly updatedAtMs: number;
    /** What the user asked for, to show while it runs and after it ends. */
    readonly request: {
        /** The USDT amount as a decimal string. */
        readonly amount: string;
        /** The Tron address it is going to. */
        readonly destination: string;
        /** The Tron address it is leaving, so a record cannot be shown for another wallet. */
        readonly from: string;
        /**
         * The network fee this send pays, when it pays one: absent for a send
         * that rides on a credit or where the terms ask for none.
         */
        readonly fee?: { readonly amount: string; readonly address: string };
    };
    /** Every transfer signed for this send, oldest first, recorded before it was posted. */
    readonly transfers: readonly UsdtSendTransfer[];
    /** The transfer that reached a block. */
    readonly txID?: string;
    /** Why it did not go out, or why that is not known. Safe to show. */
    readonly sendError?: {
        readonly code: string;
        readonly message: string;
        readonly remedy: TronSendRemedy;
    };
};

export type UsdtSendRecordStore = {
    readonly get: () => UsdtSendRecord | null;
    readonly set: (record: UsdtSendRecord | null) => void;
    readonly getCredit: () => UsdtSendCredit | null;
    readonly setCredit: (credit: UsdtSendCredit | null) => void;
};

export type UsdtSendRunnerDeps = {
    readonly send: (params: UsdtSendParams) => Promise<UsdtSendReceipt>;
    readonly confirm: (transfer: SubmittedTransfer) => Promise<unknown>;
    readonly settleTransfer: (txID: string, expirationMs: number) => Promise<UsdtTransferFate>;
    readonly now: () => number;
    readonly newId: () => string;
};

const DEFAULT_DEPS: UsdtSendRunnerDeps = {
    send: params => sendUsdt(params),
    confirm: transfer => confirmUsdtTransfer(transfer),
    settleTransfer: (txID, expirationMs) => awaitUsdtTransferOutcome(txID, expirationMs),
    now: () => Date.now(),
    newId: () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
};

export type UsdtSendStart = {
    readonly account: SendingAccount;
    /** The Tron address to send to. */
    readonly to: string;
    /** The amount as a decimal string, for display. */
    readonly amount: string;
    /** The same amount in USDT's smallest unit, as the send takes it. */
    readonly amountUnits: string;
    readonly sign: UsdtTransferSigner;
    /**
     * The network fee to pay first, from the backend's terms, or null when the
     * terms ask for none. A credit from an earlier send is used instead of
     * paying when there is one for this address.
     */
    readonly fee: UsdtSendFee | null;
};

export type UsdtSendRunner = {
    /** Whether a new send may start: not while a transfer could still land. */
    canStart(): boolean;
    /**
     * Record the send, then sign it and wait for it to land. Returns once the
     * record is written, before anything is signed; the rest runs on and
     * reports through the record. Throws when a send is already under way.
     */
    start(input: UsdtSendStart): void;
    /** Carry on with the recorded send: settle an interrupted one against the chain. */
    resume(): void;
    /** The paid fee the next send from `from` would ride on, if any. */
    creditFor(from: string): UsdtSendCredit | null;
    /**
     * Forget the recorded send, when that is safe: once it has ended either
     * way. Returns whether it was forgotten. An unconfirmed send is never
     * forgotten, because its transfer may still land.
     */
    dismiss(): boolean;
};

const NOTHING_MOVED = 'The transfer did not go out, so no USDT moved.';

const UNCONFIRMED =
    'Could not confirm whether your transfer went out. It may still land, so do not send this USDT again until this is settled. Check again once you are online.';

/** A send in one of these phases has ended, and may be replaced or forgotten. */
const ENDED: readonly UsdtSendPhase[] = ['sent', 'not_sent'];

const usable = (credit: UsdtSendCredit | null, from: string): UsdtSendCredit | null =>
    credit && credit.from === from ? credit : null;

/** Why the send failed, as the record keeps it. */
function sendFailure(error: unknown, signed: boolean): Pick<UsdtSendRecord, 'phase' | 'sendError'> {
    // The send module has settled these against the backend or the chain:
    // nothing moved, and its message says what to do.
    if (error instanceof TronSendError && !error.indeterminate) {
        return { phase: 'not_sent', sendError: { code: error.code, message: error.message, remedy: error.remedy } };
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
        sendError: { code: 'NOT_SENT', message: 'The transfer could not be prepared. Nothing was sent.', remedy: 'none' },
    };
}

export function createUsdtSendRunner(
    store: UsdtSendRecordStore,
    deps: UsdtSendRunnerDeps = DEFAULT_DEPS,
): UsdtSendRunner {
    /** A send or a check is running. Either may learn that a transfer is out. */
    let running = false;

    /** Update the record, unless it was dismissed or replaced while the work ran. */
    const patch = (id: string, change: Partial<UsdtSendRecord>) => {
        const record = store.get();
        if (!record || record.id !== id) return;
        store.set({ ...record, ...change, updatedAtMs: deps.now() });
    };

    const canStart = () => {
        const record = store.get();
        return !running && (!record || ENDED.includes(record.phase));
    };

    const creditFor = (from: string) => usable(store.getCredit(), from);

    /** The transfers of one leg on record, oldest first. */
    const transfersOf = (leg: UsdtSendLeg) => (store.get()?.transfers ?? []).filter(t => t.leg === leg);

    async function send(id: string, input: UsdtSendStart): Promise<void> {
        const from = input.account.address;
        const record = (leg: UsdtSendLeg) => (transfer: SubmittedTransfer) => {
            const current = store.get();
            if (!current || current.id !== id) return;
            patch(id, {
                transfers: [...current.transfers, { txID: transfer.txID, expirationMs: transfer.expirationMs, leg }],
            });
        };
        let leg: UsdtSendLeg = 'send';
        try {
            let credit = creditFor(from);
            if (input.fee && !credit) {
                // The fee first, and only once it is in a block: a send that
                // names a fee the backend cannot see yet is refused, and a
                // fee that never lands must not be paid for twice.
                leg = 'fee';
                patch(id, { phase: 'paying_fee' });
                const paid = await deps.send({
                    from: input.account,
                    to: input.fee.address,
                    amountUnits: input.fee.amountUnits,
                    sign: input.sign,
                    meta: { purpose: 'fee' },
                    onSubmit: record('fee'),
                });
                await deps.confirm(paid);
                credit = {
                    txID: paid.txID,
                    from,
                    amount: input.fee.amount,
                    address: input.fee.address,
                    paidAtMs: deps.now(),
                };
                store.setCredit(credit);
                leg = 'send';
                patch(id, { phase: 'sending' });
            }
            const receipt = await deps.send({
                from: input.account,
                to: input.to,
                amountUnits: input.amountUnits,
                sign: input.sign,
                meta: credit ? { purpose: 'send', feeTxID: credit.txID } : { purpose: 'send' },
                onSubmit: record('send'),
            });
            await deps.confirm(receipt);
            // The send landed, so the fee it named is spent.
            if (credit) store.setCredit(null);
            patch(id, { phase: 'sent', txID: receipt.txID, sendError: undefined });
        } catch (error) {
            if (error instanceof TronSendError && error.code === 'FEE_REQUIRED') {
                // The backend has no record of the fee this send named. Paying
                // again is the only way forward, so the credit is forgotten.
                store.setCredit(null);
            }
            const signed = transfersOf(leg).length > 0;
            patch(id, sendFailure(error, signed));
        }
    }

    /**
     * Settle an interrupted send from the chain: the send's own transfers
     * first, newest first, as only one can have landed. Then the fee's, so a
     * fee that landed for a send that did not is kept as a credit.
     */
    async function check(id: string): Promise<void> {
        const record = store.get();
        if (!record || record.id !== id) return;
        patch(id, { phase: 'checking' });
        try {
            const sends = record.transfers.filter(t => t.leg === 'send');
            for (const transfer of [...sends].reverse()) {
                const fate = await deps.settleTransfer(transfer.txID, transfer.expirationMs);
                if (fate.status === 'succeeded') {
                    if (record.request.fee || usable(store.getCredit(), record.request.from)) store.setCredit(null);
                    patch(id, { phase: 'sent', txID: transfer.txID, sendError: undefined });
                    return;
                }
            }
            const fees = record.transfers.filter(t => t.leg === 'fee');
            if (record.request.fee && !usable(store.getCredit(), record.request.from)) {
                for (const transfer of [...fees].reverse()) {
                    const fate = await deps.settleTransfer(transfer.txID, transfer.expirationMs);
                    if (fate.status === 'succeeded') {
                        store.setCredit({
                            txID: transfer.txID,
                            from: record.request.from,
                            amount: record.request.fee.amount,
                            address: record.request.fee.address,
                            paidAtMs: deps.now(),
                        });
                        break;
                    }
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

    /** Errors are recorded where they happen, never thrown from here. */
    function run(work: () => Promise<void>): void {
        running = true;
        void work()
            .catch(() => undefined)
            .finally(() => {
                running = false;
            });
    }

    return {
        canStart,

        start(input) {
            if (!canStart()) {
                throw new Error('A send is already under way');
            }
            const now = deps.now();
            const id = deps.newId();
            const from = input.account.address;
            // Planned here, so a send interrupted before its fee landed can
            // still turn that fee into a credit when it is settled later.
            const paysFee = input.fee !== null && !creditFor(from);
            store.set({
                id,
                phase: paysFee ? 'paying_fee' : 'sending',
                startedAtMs: now,
                updatedAtMs: now,
                request: {
                    amount: input.amount,
                    destination: input.to,
                    from,
                    ...(paysFee && input.fee ? { fee: { amount: input.fee.amount, address: input.fee.address } } : {}),
                },
                transfers: [],
            });
            run(() => send(id, input));
        },

        resume() {
            const record = store.get();
            if (!record || running) return;
            if (
                record.phase === 'paying_fee' ||
                record.phase === 'sending' ||
                record.phase === 'checking' ||
                record.phase === 'unconfirmed'
            ) {
                // Not sending in this session, so the app stopped mid-send or
                // the outcome was unreadable. The chain decides what happened.
                run(() => check(record.id));
            }
        },

        dismiss() {
            const record = store.get();
            if (!record) return true;
            if (running || !ENDED.includes(record.phase)) return false;
            store.set(null);
            return true;
        },

        creditFor,
    };
}

/* ------------------------------------------------------------------ */
/* What the screen says about it                                       */
/* ------------------------------------------------------------------ */

export type UsdtSendView = {
    readonly title: string;
    readonly detail: string;
    readonly tone: 'working' | 'success' | 'problem';
    /** Work is under way: show a spinner and no buttons. */
    readonly busy: boolean;
    /** Nothing moved and another attempt is reasonable. */
    readonly canRetry: boolean;
    /** A transfer may still land, so settle it rather than sending again. */
    readonly canCheckAgain: boolean;
    /** Show the transfer id, for support and for a block explorer. */
    readonly txID?: string;
};

/** A remedy that means nothing moved and trying again now is reasonable. */
const RETRYABLE: ReadonlySet<TronSendRemedy> = new Set<TronSendRemedy>(['retry', 'wait', 'retry_later']);

/**
 * Where a send is, for the screen that shows it.
 *
 * Kept beside the record rather than in the screen so the mapping, which
 * decides what a user is told about their money, is unit-tested. Nothing here
 * says the transfer did not go out unless the phase is the one the chain or
 * the backend settled.
 */
export function describeUsdtSend(record: UsdtSendRecord, credit: UsdtSendCredit | null = null): UsdtSendView {
    // The send's own transfer id where there is one. A fee's id is not the
    // transfer the user is waiting on, so it is not shown as such.
    const sends = record.transfers.filter(t => t.leg === 'send');
    const latest = record.txID ?? sends[sends.length - 1]?.txID;
    const withTx = (view: Omit<UsdtSendView, 'txID'>): UsdtSendView => ({
        ...view,
        ...(latest ? { txID: latest } : {}),
    });
    const kept = usable(credit, record.request.from);

    switch (record.phase) {
        case 'paying_fee':
            return withTx({
                title: 'Paying the network fee',
                detail: `Paying the ${record.request.fee?.amount ?? ''} USDT network fee first. Your ${record.request.amount} USDT follows once it is through. This usually takes about a minute each.`,
                tone: 'working',
                busy: true,
                canRetry: false,
                canCheckAgain: false,
            });
        case 'sending':
            return withTx({
                title: 'Sending your USDT',
                detail: `Your ${record.request.amount} USDT is on its way to ${record.request.destination}. This usually takes about a minute.`,
                tone: 'working',
                busy: true,
                canRetry: false,
                canCheckAgain: false,
            });
        case 'checking':
            return withTx({
                title: 'Checking your transfer',
                detail: 'The app closed while your transfer was being sent. Checking the Tron network to see whether it went out.',
                tone: 'working',
                busy: true,
                canRetry: false,
                canCheckAgain: false,
            });
        case 'unconfirmed':
            return withTx({
                title: 'Not confirmed yet',
                detail: record.sendError?.message ?? 'Could not confirm whether your transfer went out.',
                tone: 'problem',
                busy: false,
                canRetry: false,
                canCheckAgain: true,
            });
        case 'not_sent':
            return withTx({
                title: 'Not sent',
                detail:
                    (record.sendError?.message ?? NOTHING_MOVED) +
                    (kept ? ` Your ${kept.amount} USDT network fee was paid and covers your next try.` : ''),
                tone: 'problem',
                busy: false,
                canRetry: RETRYABLE.has(record.sendError?.remedy ?? 'none'),
                canCheckAgain: false,
            });
        case 'sent':
            return withTx({
                title: 'Sent',
                detail: `${record.request.amount} USDT is on its way to ${record.request.destination}.`,
                tone: 'success',
                busy: false,
                canRetry: false,
                canCheckAgain: false,
            });
    }
}
