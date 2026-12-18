import BigNumber from "bignumber.js";
import { useNavigation } from "@react-navigation/native";
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, TextInput, View } from "react-native";

import { ScreenLayout, Text } from "@Cypher/component-library";
import { GradientButton } from "@Cypher/components";
import { getFlashnetPair } from "@Cypher/api/flashnetAPIs";
import { dispatchReset, resetAndNavigate } from "@Cypher/helpers/navigation";
import { AmountOutOfRangeError } from "@Cypher/services/chainSwap";
import { resolveHotVaultTronAccount } from "@Cypher/services/tron/account";
import { formatUsdtAmount, formatUsdtExact } from "@Cypher/services/tron/format";
import {
    type PreparedBitcoinSale,
    USDT_TRON_SETTLE,
    prepareBitcoinSale,
    satsOfBitcoin,
} from "@Cypher/services/tron/sellConversion";
import {
    assertSaleAmount,
    depositAssetForSale,
    estimateStrikeSaleReserve,
    isLightningRefundTarget,
    knownLightningRefundTarget,
    lightningRefundPrefill,
    normalizeLightningRefundTarget,
    saleTooSmallFloor,
    strikeInvoiceForSale,
} from "@Cypher/services/tron/sellSource";
import { formatSats } from "@Cypher/services/tron/swapDestination";
import { describeQuoteError, type QuoteRefusal } from "@Cypher/services/tron/swapMessages";
import useAuthStore from "@Cypher/stores/authStore";
import useUsdtSwapStore, { usdtSwapRunner, whenUsdtSwapStoreReady } from "@Cypher/stores/usdtSwapStore";
import { colors } from "@Cypher/style-guide";

import { BlueStorageContext } from "../../../blue_modules/storage-context";
import Biometric from "../../../class/biometrics";
import loc from "../../../loc";
import { strikeBitcoinSats } from "./strikeBalance";
import styles from "./styles";

type Ready = {
    readonly prepared: PreparedBitcoinSale;
    /** Sats kept back for Strike's routing fee, and the most that can leave. */
    readonly reserveSats: number;
    readonly grossAtMostSats: number;
    /** The Lightning refund target the quote carries. */
    readonly refundTarget: string;
};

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

/** Why a sale could not be quoted, in the sale's own units. */
function describeSaleError(error: unknown): QuoteRefusal {
    const t = loc.cypherbox.usdt_sale;
    if (error instanceof AmountOutOfRangeError) {
        if (error.min !== undefined) {
            return { message: fmt(t.strike_below_min, { sats: formatSats(satsOfBitcoin(error.min)) }), action: 'change_amount' };
        }
        if (error.max !== undefined) {
            return { message: fmt(t.above_max, { btc: error.max }), action: 'change_amount' };
        }
        // Flashnet refused the amount without naming a bound: the Lightning
        // route has a floor above what its limits state.
        return { message: t.too_small_lightning, action: 'change_amount' };
    }
    const floor = saleTooSmallFloor(error);
    if (floor !== null) return { message: t.too_small_lightning, action: 'change_amount' };
    const generic = describeQuoteError(error, false);
    // The deposit refusals are worded for USDT; this quote deposits bitcoin.
    return generic.action === 'change_amount' ? { message: t.quote_failed, action: 'retry' } : generic;
}

/**
 * Sell bitcoin from a Strike account: the quote, Strike's fee headroom, and
 * the one tap that pays.
 *
 * The Strike twin of ArkSaleConfirm, with one rail: Strike can only pay a
 * Lightning invoice, so the sale is always quoted on Flashnet's Lightning
 * route, and that route needs a Lightning refund address of the user's,
 * where Flashnet returns the sats if the Tron leg fails after Strike has
 * paid. The signed-in Strike handle is filled in; the field stays editable,
 * and a different address gets its own quote, since the refund target is
 * bound at booking. Blank is refused: without a refund target there is no
 * route for Strike.
 *
 * Strike names its routing fee only when it pays, so the screen shows the
 * rail's own headroom figure instead of a fee, and refuses a sale the
 * account could not cover with it. The price holds until broadcastBy, and
 * the invoice dies with the quote, so a late tap gets a new quote rather
 * than a failed payment. Swap now asks for biometrics where they are on,
 * then hands the sale to the runner, which records it before Strike pays.
 */
export default function StrikeSaleConfirm({ sendAmount, receiveAmount }: Props) {
    const navigation = useNavigation<any>();
    const { walletID, isStrikeAuth, strikeMe, strikeUser, user } = useAuthStore();
    const { wallets } = useContext(BlueStorageContext);
    const rememberedTarget = useUsdtSwapStore((state) => state.saleRefundTarget);
    const t = loc.cypherbox.usdt_sale;

    // Memoised: the derivation runs BIP39's PBKDF2 over 2048 rounds.
    const account = useMemo(() => resolveHotVaultTronAccount(wallets, walletID), [wallets, walletID]);
    const spendableSats = strikeBitcoinSats(strikeUser);

    const [quote, setQuote] = useState<QuoteState>({ kind: 'quoting' });
    // The Strike handle first: a refund should land where the sats came
    // from. The remembered address only when the account has no handle.
    const [refundTyped, setRefundTyped] = useState(
        () =>
            knownLightningRefundTarget({
                remembered: lightningRefundPrefill({ strikeUsername: strikeMe?.username }),
                prefill: knownLightningRefundTarget({
                    remembered: rememberedTarget,
                    prefill: lightningRefundPrefill({ coinosUsername: user?.username }),
                }),
            }) ?? '',
    );
    const refundTarget = normalizeLightningRefundTarget(refundTyped);
    const refundValid = isLightningRefundTarget(refundTarget);
    const [slowQuote, setSlowQuote] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [starting, setStarting] = useState(false);
    const startingRef = useRef(false);
    // Each request's number: an answer to an older one, or one landing after
    // the screen closed, is dropped.
    const quoteRun = useRef(0);

    const requestQuote = useCallback(async (target: string | null) => {
        const run = ++quoteRun.current;
        if (!account) {
            setQuote({ kind: 'refused', refusal: { message: t.no_tron_address, action: 'none' } });
            return;
        }
        if (!isStrikeAuth) {
            setQuote({ kind: 'refused', refusal: { message: t.no_strike_account, action: 'none' } });
            return;
        }
        if (!isLightningRefundTarget(target) || !target) {
            setQuote({ kind: 'refused', refusal: { message: t.strike_refund_required, action: 'retry' } });
            return;
        }
        setQuote({ kind: 'quoting' });
        try {
            const deposit = depositAssetForSale('strike');
            const pair = await getFlashnetPair(deposit, USDT_TRON_SETTLE, sendAmount);
            assertSaleAmount(sendAmount, pair);
            const prepared = await prepareBitcoinSale({
                amountBtc: sendAmount,
                settleAddress: account.address,
                refundAddress: target,
                deposit,
            });
            if (run !== quoteRun.current) return;
            // Refused here, before anything is shown, if the quote is not one
            // Strike can pay.
            strikeInvoiceForSale(prepared);
            const { reserveSats, grossAtMostSats } = await estimateStrikeSaleReserve(prepared);
            if (run !== quoteRun.current) return;
            if (grossAtMostSats > spendableSats) {
                setQuote({
                    kind: 'refused',
                    refusal: {
                        message: fmt(t.strike_gross_exceeds, { spendable: formatSats(spendableSats), gross: formatSats(grossAtMostSats) }),
                        action: 'change_amount',
                    },
                });
                return;
            }
            setNowMs(Date.now());
            // Remembered once a quote carries it, so the next sale starts with it.
            useUsdtSwapStore.getState().setSaleRefundTarget(target);
            setQuote({ kind: 'ready', ready: { prepared, reserveSats, grossAtMostSats, refundTarget: target } });
        } catch (error) {
            if (run !== quoteRun.current) return;
            setQuote({ kind: 'refused', refusal: describeSaleError(error) });
        }
    }, [account, isStrikeAuth, sendAmount, spendableSats, t]);

    // Book once, on opening. Not on the dependencies: the wallet list is
    // rebuilt as the app saves, and each rebuild would book another quote.
    const requestQuoteRef = useRef(requestQuote);
    requestQuoteRef.current = requestQuote;
    const initialTargetRef = useRef(refundTarget);
    useEffect(() => {
        void requestQuoteRef.current(initialTargetRef.current);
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
        if (startingRef.current || quote.kind !== 'ready' || !canSwap || !account) return;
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
                    source: 'strike',
                    prepared: quote.ready.prepared,
                    // Strike says what it charged only once it has paid.
                    feeSats: null,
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
                void requestQuote(refundTarget);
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
    // A valid target other than the quoted one needs its own quote, since the
    // refund address is bound at booking.
    const targetChanged = ready !== null && refundValid && refundTarget !== ready.refundTarget;
    const canSwap = ready !== null && !expired && !targetChanged;
    const firm = ready ? ready.prepared.quote.settleAmountIsFirm !== false : false;
    const price =
        ready && new BigNumber(ready.prepared.depositAmount).isGreaterThan(0)
            ? new BigNumber(ready.prepared.settleAmount).dividedBy(ready.prepared.depositAmount).toFormat(0)
            : null;

    return (
        <ScreenLayout disableScroll showToolbar isBackButton title={t.title}>
            <ScrollView
                style={styles.main}
                contentContainerStyle={styles.content}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
            >
                <View style={styles.refundSection}>
                    <Text bold style={styles.rowLabel}>{t.refund_title}</Text>
                    <Text style={styles.refundHint}>{t.strike_refund_hint}</Text>
                    <View style={refundValid ? styles.refundField : [styles.refundField, styles.refundFieldBad]}>
                        <TextInput
                            style={styles.refundInput}
                            value={refundTyped}
                            onChangeText={setRefundTyped}
                            placeholder={t.refund_placeholder}
                            placeholderTextColor="#666"
                            autoCapitalize="none"
                            autoCorrect={false}
                            keyboardType="email-address"
                            editable={!starting}
                            returnKeyType="done"
                            onSubmitEditing={() => {
                                if (refundValid && (quote.kind !== 'ready' || targetChanged)) void requestQuote(refundTarget);
                            }}
                        />
                    </View>
                    {!refundValid && <Text style={styles.refundError}>{t.refund_invalid}</Text>}
                </View>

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

                {ready && (
                    <View>
                        <Row label={t.you_send} value={`${formatSats(ready.prepared.depositSats)} sats`} emphasis />
                        <Text style={styles.rowNote}>{t.from_strike}</Text>

                        <Row label={t.strike_fee_reserve} value={`${formatSats(ready.reserveSats)} sats`} />
                        <Row label={t.strike_leaves_at_most} value={`${formatSats(ready.grossAtMostSats)} sats`} />
                        <Text style={styles.rowNote}>{t.strike_fee_note}</Text>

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

                        <Row label={t.over} value={t.over_lightning} />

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
                        <Text style={styles.rowNote}>{fmt(t.lightning_expiry_note, { wallet: t.wallet_strike })}</Text>
                        <Text style={styles.rowNote}>{fmt(t.refund_quoted_with, { target: ready.refundTarget })}</Text>
                    </View>
                )}
            </ScrollView>

            <View style={styles.footer}>
                {ready && <Text style={styles.caution}>{fmt(t.caution, { wallet: t.wallet_strike })}</Text>}
                {ready && targetChanged && (
                    <GradientButton
                        style={styles.button}
                        title={t.refund_reprice}
                        onPress={() => void requestQuote(refundTarget)}
                        colors_={usdtColors}
                    />
                )}
                {ready && !targetChanged && !expired && (
                    <GradientButton
                        style={styles.button}
                        title={starting ? t.starting : t.swap_now}
                        disabled={starting}
                        onPress={onSwap}
                        colors_={usdtColors}
                    />
                )}
                {ready && !targetChanged && expired && (
                    <GradientButton
                        style={styles.button}
                        title={t.new_quote}
                        onPress={() => void requestQuote(refundTarget)}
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
