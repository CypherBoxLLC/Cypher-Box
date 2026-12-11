import BigNumber from "bignumber.js";
import { useNavigation } from "@react-navigation/native";
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, View } from "react-native";

import { ScreenLayout, Text } from "@Cypher/component-library";
import { GradientButton } from "@Cypher/components";
import { getFlashnetPair } from "@Cypher/api/flashnetAPIs";
import { dispatchReset, resetAndNavigate } from "@Cypher/helpers/navigation";
import { getArkOnchainAddress } from "@Cypher/services/ark";
import type { ArkSendFeeView } from "@Cypher/services/ark/send";
import { AmountOutOfRangeError } from "@Cypher/services/chainSwap";
import { resolveHotVaultTronAccount } from "@Cypher/services/tron/account";
import { formatUsdtAmount, formatUsdtExact } from "@Cypher/services/tron/format";
import {
    LIGHTNING_BTC_DEPOSIT,
    type PreparedBitcoinSale,
    USDT_TRON_SETTLE,
    prepareBitcoinSale,
    satsOfBitcoin,
} from "@Cypher/services/tron/sellConversion";
import {
    arkLightningRefundTarget,
    assertSaleAmount,
    chooseArkDepositRail,
    depositAssetForSale,
    estimateArkSaleFee,
    railOfSale,
    saleTooSmallFloor,
} from "@Cypher/services/tron/sellSource";
import { formatSats } from "@Cypher/services/tron/swapDestination";
import { describeQuoteError, type QuoteRefusal } from "@Cypher/services/tron/swapMessages";
import useAuthStore from "@Cypher/stores/authStore";
import { usdtSwapRunner, whenUsdtSwapStoreReady } from "@Cypher/stores/usdtSwapStore";
import { colors } from "@Cypher/style-guide";

import { BlueStorageContext } from "../../../blue_modules/storage-context";
import Biometric from "../../../class/biometrics";
import loc from "../../../loc";
import styles from "./styles";

type Ready = { readonly prepared: PreparedBitcoinSale; readonly fee: ArkSendFeeView };

type QuoteState =
    | { readonly kind: 'quoting' }
    | { readonly kind: 'ready'; readonly ready: Ready }
    | { readonly kind: 'refused'; readonly refusal: QuoteRefusal };

/** When to say a quote is slow: our backend can take most of a minute to wake. */
const SLOW_QUOTE_MS = 8_000;

type Props = {
    /** The bitcoin to sell, as a decimal string, as the card worked it out. */
    readonly sendAmount: string;
    /** The card's indicative USDT figure, shown until the quote replaces it. */
    readonly receiveAmount: string | null;
};

const fmt = (text: string, values: Record<string, string | number>) => String(loc.formatString(text, values));

function Row({ label, value, emphasis = false }: { label: string; value: string; emphasis?: boolean }) {
    return (
        <View style={styles.row}>
            <Text bold style={styles.rowLabel}>{label}</Text>
            <Text bold={emphasis} style={emphasis ? [styles.rowValue, styles.rowValueEmphasis] : styles.rowValue}>
                {value}
            </Text>
        </View>
    );
}

/** Whether Flashnet offers the Lightning route right now, read only when it could be used. */
async function lightningOffered(amountBtc: string): Promise<boolean> {
    try {
        await getFlashnetPair(LIGHTNING_BTC_DEPOSIT, USDT_TRON_SETTLE, amountBtc);
        return true;
    } catch {
        return false;
    }
}

/** Why a sale could not be quoted, in the sale's own units. */
function describeSaleError(error: unknown): QuoteRefusal {
    const t = loc.cypherbox.usdt_sale;
    if (error instanceof AmountOutOfRangeError) {
        if (error.min !== undefined) {
            return { message: fmt(t.below_min, { sats: formatSats(satsOfBitcoin(error.min)) }), action: 'change_amount' };
        }
        if (error.max !== undefined) {
            return { message: fmt(t.above_max, { btc: error.max }), action: 'change_amount' };
        }
    }
    const floor = saleTooSmallFloor(error);
    if (floor !== null) {
        return {
            message: floor ? fmt(t.too_small_for_route, { usd: floor }) : t.too_small_for_route_unknown,
            action: 'change_amount',
        };
    }
    const generic = describeQuoteError(error, false);
    // The deposit refusals are worded for USDT; this quote deposits bitcoin.
    return generic.action === 'change_amount' ? { message: t.quote_failed, action: 'retry' } : generic;
}

/**
 * Sell bitcoin from the Bark Vault: the quote, the Ark fee, and the one tap
 * that pays.
 *
 * The mirror of QuoteConfirm for the selling direction. Opening the screen
 * decides the rail (see sellSource.chooseArkDepositRail), checks the amount
 * against Flashnet's bounds for that rail, books the quote with the Bark
 * Vault's own address as the refund address, and asks the vault what the send
 * will cost. Everything shown is the quote's and the vault's own figures.
 *
 * The price holds until broadcastBy, before the quote's own expiry. On chain
 * the deposit may still arrive after that, in which case Flashnet swaps it at
 * the price of the moment; the screen says so. Swap now asks for biometrics
 * where they are on, then hands the sale to the runner, which records it
 * before the vault pays. A synchronous latch stops a second tap.
 */
export default function ArkSaleConfirm({ sendAmount, receiveAmount }: Props) {
    const navigation = useNavigation<any>();
    const { walletID, isArkAuth, arkBalance, arkBalanceDetail } = useAuthStore();
    const { wallets } = useContext(BlueStorageContext);
    const t = loc.cypherbox.usdt_sale;

    // Memoised: the derivation runs BIP39's PBKDF2 over 2048 rounds.
    const account = useMemo(() => resolveHotVaultTronAccount(wallets, walletID), [wallets, walletID]);
    const spendableSats = Number(arkBalanceDetail?.spendableSats ?? arkBalance) || 0;

    const [quote, setQuote] = useState<QuoteState>({ kind: 'quoting' });
    const [slowQuote, setSlowQuote] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [starting, setStarting] = useState(false);
    const startingRef = useRef(false);
    // Each request's number: an answer to an older one, or one landing after
    // the screen closed, is dropped.
    const quoteRun = useRef(0);

    const requestQuote = useCallback(async () => {
        const run = ++quoteRun.current;
        if (!account) {
            setQuote({ kind: 'refused', refusal: { message: t.no_tron_address, action: 'none' } });
            return;
        }
        if (!isArkAuth) {
            setQuote({ kind: 'refused', refusal: { message: t.no_bark_vault, action: 'none' } });
            return;
        }
        setQuote({ kind: 'quoting' });
        try {
            // Lightning only with a refund target of the user's to give
            // Flashnet, so the route is not even asked about without one.
            const refundTarget = arkLightningRefundTarget();
            const rail = chooseArkDepositRail({
                lightningOffered: refundTarget ? await lightningOffered(sendAmount) : false,
                lightningRefundTarget: refundTarget,
            });
            const deposit = depositAssetForSale('ark', rail);
            const pair = await getFlashnetPair(deposit, USDT_TRON_SETTLE, sendAmount);
            assertSaleAmount(sendAmount, pair);
            const refundAddress = rail === 'lightning' && refundTarget ? refundTarget : await getArkOnchainAddress();
            const prepared = await prepareBitcoinSale({
                amountBtc: sendAmount,
                settleAddress: account.address,
                refundAddress,
                deposit,
            });
            if (run !== quoteRun.current) return;
            let fee: ArkSendFeeView;
            try {
                fee = await estimateArkSaleFee(prepared);
            } catch {
                if (run !== quoteRun.current) return;
                setQuote({ kind: 'refused', refusal: { message: t.fee_failed, action: 'retry' } });
                return;
            }
            if (run !== quoteRun.current) return;
            if (fee.grossAmountSats > spendableSats) {
                setQuote({
                    kind: 'refused',
                    refusal: {
                        message: fmt(t.gross_exceeds, { spendable: formatSats(spendableSats), gross: formatSats(fee.grossAmountSats) }),
                        action: 'change_amount',
                    },
                });
                return;
            }
            setNowMs(Date.now());
            setQuote({ kind: 'ready', ready: { prepared, fee } });
        } catch (error) {
            if (run !== quoteRun.current) return;
            setQuote({ kind: 'refused', refusal: describeSaleError(error) });
        }
    }, [account, isArkAuth, sendAmount, spendableSats, t]);

    // Book once, on opening. Not on the dependencies: the wallet list is
    // rebuilt as the app saves, and each rebuild would book another quote.
    const requestQuoteRef = useRef(requestQuote);
    requestQuoteRef.current = requestQuote;
    useEffect(() => {
        void requestQuoteRef.current();
        return () => {
            quoteRun.current += 1;
        };
    }, []);

    useEffect(() => {
        if (quote.kind !== 'quoting') {
            setSlowQuote(false);
            return undefined;
        }
        const timer = setTimeout(() => setSlowQuote(true), SLOW_QUOTE_MS);
        return () => clearTimeout(timer);
    }, [quote.kind]);

    useEffect(() => {
        if (quote.kind !== 'ready') return undefined;
        const timer = setInterval(() => setNowMs(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [quote.kind]);

    const secondsLeft =
        quote.kind === 'ready' ? Math.max(0, Math.floor((quote.ready.prepared.broadcastBy.getTime() - nowMs) / 1000)) : 0;
    const expired = quote.kind === 'ready' && secondsLeft <= 0;

    const onSwap = async () => {
        if (startingRef.current || quote.kind !== 'ready' || expired || !account) return;
        startingRef.current = true;
        setStarting(true);
        let showProgress = false;
        try {
            if (await Biometric.isBiometricUseCapableAndEnabled()) {
                if (!(await Biometric.unlockWithBiometrics())) return;
            }
            // The prompt can outlast the price.
            if (Date.now() >= quote.ready.prepared.broadcastBy.getTime()) {
                setNowMs(Date.now());
                return;
            }
            await whenUsdtSwapStoreReady();
            if (usdtSwapRunner.canStart()) {
                usdtSwapRunner.startSale({
                    prepared: quote.ready.prepared,
                    feeSats: quote.ready.fee.feeSats,
                    request: { usdtAmount: quote.ready.prepared.settleAmount, destination: account.address },
                });
            }
            // Either way there is now a swap under way, and that is what to show.
            showProgress = true;
        } catch {
            // Only reached before startSale() took the swap: nothing was paid.
            setQuote({ kind: 'refused', refusal: { message: t.could_not_start, action: 'retry' } });
        } finally {
            if (!showProgress) {
                startingRef.current = false;
                setStarting(false);
            }
        }
        if (showProgress) {
            resetAndNavigate('HomeScreen', 'UsdtSwapProgress');
        }
    };

    const onRefusalAction = (refusal: QuoteRefusal) => {
        switch (refusal.action) {
            case 'retry':
                void requestQuote();
                return;
            case 'change_amount':
            case 'change_destination':
                navigation.goBack();
                return;
            case 'none':
                dispatchReset('HomeScreen');
        }
    };

    const refusalButtonTitle = (refusal: QuoteRefusal) =>
        refusal.action === 'retry' ? t.try_again : refusal.action === 'none' ? t.home : 'Change amount';

    const usdtColors = [colors.usdt.gradient1, colors.usdt.gradient2];

    const ready = quote.kind === 'ready' ? quote.ready : null;
    const rail = ready ? railOfSale(ready.prepared) : null;
    const firm = ready ? ready.prepared.quote.settleAmountIsFirm !== false : false;
    const price =
        ready && new BigNumber(ready.prepared.depositAmount).isGreaterThan(0)
            ? new BigNumber(ready.prepared.settleAmount).dividedBy(ready.prepared.depositAmount).toFormat(0)
            : null;

    return (
        <ScreenLayout disableScroll showToolbar isBackButton title={t.title}>
            <ScrollView style={styles.main} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
                {quote.kind === 'quoting' && (
                    <View style={styles.center}>
                        <ActivityIndicator size="large" color={colors.usdt.light} />
                        <Text style={styles.quiet}>{t.quoting}</Text>
                        {slowQuote && <Text style={styles.quiet}>{t.quoting_slow}</Text>}
                        {!!receiveAmount && (
                            <Text style={styles.quiet}>{fmt(t.about, { amount: formatUsdtAmount(receiveAmount) })}</Text>
                        )}
                    </View>
                )}

                {quote.kind === 'refused' && (
                    <View style={styles.center}>
                        <Text bold style={styles.refusalTitle}>{t.no_quote}</Text>
                        <Text style={styles.refusal}>{quote.refusal.message}</Text>
                    </View>
                )}

                {ready && rail && (
                    <View>
                        <Row label={t.you_send} value={`${formatSats(ready.prepared.depositSats)} sats`} emphasis />
                        <Text style={styles.rowNote}>{t.from_bark_vault}</Text>

                        <Row label={t.bark_fee} value={`${formatSats(ready.fee.feeSats)} sats`} />
                        <Row label={t.leaves_vault} value={`${formatSats(ready.fee.grossAmountSats)} sats`} />

                        <Row
                            label={t.you_receive}
                            value={
                                firm
                                    ? `${formatUsdtExact(ready.prepared.settleAmount)} USDT`
                                    : fmt(t.about, { amount: formatUsdtAmount(ready.prepared.settleAmount) })
                            }
                            emphasis
                        />
                        <Text style={styles.rowNote}>{firm ? t.receive_note_firm : t.receive_note_estimate}</Text>

                        <Row label={t.over} value={rail === 'lightning' ? t.over_lightning : t.over_onchain} />

                        <View style={styles.row}>
                            <Text bold style={styles.rowLabel}>{t.to}</Text>
                            <View style={styles.destinationBox}>
                                <Text style={styles.destinationValue}>{ready.prepared.order.settleAddress}</Text>
                            </View>
                        </View>

                        {price !== null && <Row label={t.price} value={fmt(t.price_value, { price })} />}

                        <Text style={secondsLeft > 0 ? styles.countdown : [styles.countdown, styles.countdownExpired]}>
                            {secondsLeft > 0
                                ? secondsLeft === 1
                                    ? t.holds_for_one
                                    : fmt(t.holds_for, { seconds: secondsLeft })
                                : t.expired}
                        </Text>
                        {rail === 'onchain' && <Text style={styles.rowNote}>{t.late_onchain_note}</Text>}
                    </View>
                )}
            </ScrollView>

            <View style={styles.footer}>
                {ready && <Text style={styles.caution}>{t.caution}</Text>}
                {ready && !expired && (
                    <GradientButton
                        style={styles.button}
                        title={starting ? t.starting : t.swap_now}
                        disabled={starting}
                        onPress={onSwap}
                        colors_={usdtColors}
                    />
                )}
                {ready && expired && (
                    <GradientButton
                        style={styles.button}
                        title={t.new_quote}
                        onPress={() => void requestQuote()}
                        colors_={usdtColors}
                    />
                )}
                {quote.kind === 'refused' && (
                    <GradientButton
                        style={styles.button}
                        title={refusalButtonTitle(quote.refusal)}
                        onPress={() => onRefusalAction(quote.refusal)}
                        colors_={usdtColors}
                    />
                )}
            </View>
        </ScreenLayout>
    );
}
