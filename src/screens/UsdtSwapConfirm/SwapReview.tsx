import BigNumber from "bignumber.js";
import { useNavigation } from "@react-navigation/native";
import React, { useContext, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, View } from "react-native";

import { ScreenLayout, Text } from "@Cypher/component-library";
import { GradientButton } from "@Cypher/components";
import { getTronConversionTerms, type TronConversionTerms } from "@Cypher/api/flashnetAPIs";
import { formatSats } from "@Cypher/services/tron/swapDestination";
import { describeLightningFloor, describeSizedPayoutFloor } from "@Cypher/services/tron/swapMessages";
import { resolveHotVaultTronAccount } from "@Cypher/services/tron/account";
import { RECOMMENDED_SWAP_USDT, USDT_ASSET_LABEL } from "@Cypher/services/tron/constants";
import { prepareBitcoinSale } from "@Cypher/services/tron/sellConversion";
import { bookVaultSale } from "@Cypher/services/tron/vaultSale";
import {
    type SaleSourceBalance,
    knownLightningRefundTarget,
    lightningRefundPrefill,
    chooseArkDepositRail,
    eligibleSaleSources,
    isBitcoinSaleSource,
} from "@Cypher/services/tron/sellSource";
import { FEATURE_ARK_ENABLED } from "@Cypher/services/ark";
import { formatUsdtAmount, formatUsdtExact } from "@Cypher/services/tron/format";
import {
    type SwapDirection,
    formatBitcoinAmount,
    formatRateLine,
    isBuyingBitcoin,
    receiveAssetOf,
    satsFromBitcoin,
    sendAssetOf,
} from "@Cypher/services/tron/swapConvert";
import useAuthStore from "@Cypher/stores/authStore";
import useUsdtSwapStore, { usdtSwapRunner, whenUsdtSwapStoreReady } from "@Cypher/stores/usdtSwapStore";
import { colors } from "@Cypher/style-guide";

import { BlueStorageContext } from "../../../blue_modules/storage-context";
import loc from "../../../loc";
import {
    type LightningPayoutPricing,
    invoiceForSwapPayout,
    isLightningPayoutWallet,
    isSwapPayoutWallet,
    offersOpenInvoice,
    priceLightningPayout,
} from "./lightningPayout";
import type { VaultSale } from "../UsdtSwapCapsules/coverage";
import { strikeBitcoinSats } from "./strikeBalance";
import { addressForVaultPayout, findVaultWallet, isVaultPayoutWallet } from "./vaultPayout";
import WalletPicker, { WALLET_LABEL, type SwapWallet, useAvailableSwapWallets } from "./WalletPicker";
import styles, { review } from "./styles";

type Props = {
    readonly direction: SwapDirection;
    /** The asset being spent, as the card worked it out. Decimal string. */
    readonly sendAmount: string;
    /** The asset being received, at the card's rate. Decimal string. */
    readonly receiveAmount: string;
    /** The card's indicative rate, settle per deposit unit, or null. */
    readonly rate: string | null;
};

/** One line of the fee breakdown. */
function FeeRow({ label, value }: { label: string; value: string }) {
    return (
        <View style={review.feeRow}>
            <Text style={review.feeLabel}>{label}</Text>
            <Text style={review.feeValue}>{value}</Text>
        </View>
    );
}

/** An amount and what it is, as the block at the top of the review shows it. */
function Amount({ label, value, unit, sub }: { label: string; value: string; unit: string; sub?: string }) {
    return (
        <View>
            <Text style={review.amountLabel}>{label}</Text>
            <Text bold style={review.amountValue} numberOfLines={1} adjustsFontSizeToFit>
                {`${value} ${unit}`}
            </Text>
            {!!sub && <Text style={review.amountSub}>{sub}</Text>}
        </View>
    );
}

/**
 * Review a swap started from the USDT card's converter.
 *
 * The card fixed the direction and the two amounts; this screen says what they
 * cost and asks which wallet the bitcoin side uses. Buying, that is where the
 * bitcoin is deposited. Selling, it is where the bitcoin is taken from, and the
 * USDT comes back to this wallet's own Tron address, which is shown rather than
 * asked for.
 *
 * The figures here are the card's, at Flashnet's indicative rate, and the fee
 * lines are the backend's published terms. Neither is a quote. Booking the
 * quote and paying it is QuoteConfirm's job, and wiring a chosen wallet
 * through to a payout address is the step after this one: Continue says so
 * rather than pretending to start a swap.
 */
export default function SwapReview({ direction, sendAmount, receiveAmount, rate }: Props) {
    const { walletID, coldStorageWalletID, isArkAuth, arkBalance, arkBalanceDetail, strikeMe, strikeUser, user } = useAuthStore();
    const { wallets } = useContext(BlueStorageContext);
    const wallets_ = useAvailableSwapWallets();
    const buying = isBuyingBitcoin(direction);
    // Buying, Strike is not offered: its users buy bitcoin inside Strike for
    // less than this route costs, and the coins would still sit with a
    // custodian. The route is for landing bitcoin in self-custody, with CoinOS
    // as the custodial Lightning option. Strike still pays a sale.
    const offered = useMemo(() => (buying ? wallets_.filter(isSwapPayoutWallet) : wallets_), [buying, wallets_]);

    // Selling, only a wallet that holds the bitcoin can pay, and only one that
    // holds more than the amount, since every source pays its fee on top.
    // CoinOS keeps the user's sats elsewhere, so it never sells.
    const saleCandidates = useMemo(
        () => offered.filter(isBitcoinSaleSource),
        [offered],
    );
    const available = useMemo(() => {
        if (buying) return offered;
        const sats = new BigNumber(sendAmount).shiftedBy(8).integerValue(BigNumber.ROUND_CEIL).toNumber();
        const ids = { hot: walletID, cold: coldStorageWalletID };
        const balances: SaleSourceBalance[] = saleCandidates.map((source) => {
            if (source === 'ark') {
                const spendable = isArkAuth && FEATURE_ARK_ENABLED ? arkBalanceDetail?.spendableSats ?? arkBalance : 0;
                return { source, spendableSats: Number(spendable) || 0 };
            }
            if (source === 'strike') {
                return { source, spendableSats: strikeBitcoinSats(strikeUser) };
            }
            const vault = findVaultWallet(source, wallets || [], ids);
            const balance = typeof vault?.getBalance === 'function' ? Number(vault.getBalance()) : 0;
            return { source, spendableSats: Number.isFinite(balance) ? balance : 0 };
        });
        return eligibleSaleSources(balances, sats);
    }, [buying, offered, saleCandidates, sendAmount, walletID, coldStorageWalletID, wallets, isArkAuth, arkBalance, arkBalanceDetail, strikeUser]);
    const hiddenForBalance = !buying && available.length < saleCandidates.length;

    const navigation = useNavigation<any>();
    const [wallet, setWallet] = useState<SwapWallet | null>(null);
    const [terms, setTerms] = useState<TronConversionTerms | null>(null);
    /** The Lightning route's own pricing and figures, read once a Lightning wallet is picked. */
    const [lightningPricing, setLightningPricing] = useState<LightningPayoutPricing | null>(null);
    const [pricingLightning, setPricingLightning] = useState(false);
    /** Asking the chosen wallet for an invoice. A latch, so one tap asks once. */
    const [gettingInvoice, setGettingInvoice] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const askingRef = useRef(false);

    // Memoised: the derivation runs BIP39's PBKDF2 over 2048 rounds.
    const account = useMemo(() => resolveHotVaultTronAccount(wallets, walletID), [wallets, walletID]);

    useEffect(() => {
        let alive = true;
        // Never throws: falls back to the measured terms when the backend is slow.
        void getTronConversionTerms().then((t) => {
            if (alive) setTerms(t);
        });
        return () => {
            alive = false;
        };
    }, []);

    // Buying into a Lightning wallet books the Lightning route, whose rate
    // and floor are not the on-chain route's the card priced with. Priced
    // here, at the user's size, as soon as such a wallet is picked.
    const lightningWallet = buying && wallet && isLightningPayoutWallet(wallet) ? wallet : null;
    useEffect(() => {
        setLightningPricing(null);
        if (!lightningWallet) {
            setPricingLightning(false);
            return undefined;
        }
        // A sized invoice is priced net of our fee, so the terms come first.
        // They always arrive: the fallback answers when the backend is slow.
        setPricingLightning(true);
        if (!terms) return undefined;
        let alive = true;
        priceLightningPayout(lightningWallet, sendAmount, terms)
            .then((pricing) => {
                if (alive) setLightningPricing(pricing);
            })
            .catch(() => {
                // The card's figures stand, as before: the quote step prices
                // the swap for real and refuses what the route will not take.
                if (alive) setLightningPricing(null);
            })
            .finally(() => {
                if (alive) setPricingLightning(false);
            });
        return () => {
            alive = false;
        };
    }, [lightningWallet, sendAmount, terms]);
    const openInvoice = lightningWallet !== null && offersOpenInvoice(lightningWallet);
    const lightningPair = lightningWallet ? (lightningPricing?.pair ?? null) : null;
    const lightningFigures = lightningWallet ? (lightningPricing?.figures ?? null) : null;
    const shownRate = lightningPair ? lightningPair.rate : rate;
    const shownReceive = lightningFigures ? lightningFigures.receiveBtc : receiveAmount;
    // The floor in the user's terms. For a sized invoice it is the least that
    // writes one the route pays, which is above the route's own minimum.
    const lightningFloor =
        lightningWallet && lightningPair && lightningFigures?.floorUsdt
            ? openInvoice
                ? describeLightningFloor({ min: lightningFigures.floorUsdt, rate: lightningPair.rate }, false).message
                : describeSizedPayoutFloor(WALLET_LABEL[lightningWallet], lightningFigures.floorUsdt).message
            : null;

    const sendAsset = sendAssetOf(direction);
    const receiveAsset = receiveAssetOf(direction);

    const sendText = sendAsset === 'USDT' ? formatUsdtExact(sendAmount) : formatBitcoinAmount(sendAmount);
    const receiveText = receiveAsset === 'USDT' ? formatUsdtAmount(shownReceive) : formatBitcoinAmount(shownReceive);
    const receiveSub =
        receiveAsset === 'BTC'
            ? lightningFigures?.atLeastSats
                ? `at least ${formatSats(lightningFigures.atLeastSats)} sats`
                : `${satsFromBitcoin(shownReceive)} sats`
            : undefined;
    const sendSub = sendAsset === 'BTC' ? `${satsFromBitcoin(sendAmount)} sats` : undefined;

    // The published terms price a USDT deposit on Tron, which is the buying
    // direction. Selling deposits bitcoin instead, so those figures do not
    // apply and the rate is all this screen can honestly attribute.
    const fees = useMemo(() => {
        if (!buying || !terms) return null;
        const sent = new BigNumber(sendAmount);
        const proportional = sent.multipliedBy(terms.rateFee);
        const service = new BigNumber(terms.flatFee).plus(proportional);
        const total = new BigNumber(terms.charge).plus(service);
        // Each fee as a share of what is being sent. The Tron cost is flat, so
        // its percentage is the figure that actually moves with the amount:
        // it is most of the cost on a small swap and nearly none on a large
        // one, and only a percentage shows that.
        const share = (part: BigNumber) =>
            sent.isGreaterThan(0) ? `${part.dividedBy(sent).multipliedBy(100).toFixed(2)}%` : null;
        const money = (part: BigNumber) => `${part.decimalPlaces(2, BigNumber.ROUND_UP).toFixed(2)} USDT`;
        const line = (part: BigNumber) => {
            const pct = share(part);
            return pct ? `${pct}, ${money(part)}` : money(part);
        };
        return { total: line(total) };
    }, [buying, terms, sendAmount]);

    const rateLine = formatRateLine(shownRate, direction);
    // Allowed, just poor value. Never a reason to block: the floor that
    // refuses is the backend's, and this only explains the tradeoff.
    const smallSwap = buying && new BigNumber(sendAmount).isLessThan(RECOMMENDED_SWAP_USDT);
    const pickerTitle = buying ? 'DEPOSIT BITCOIN TO' : loc.cypherbox.usdt_sale.source_title;
    // How the Bark Vault would pay, told here so the user knows what the
    // quote screen will ask of the vault before they get there. Lightning
    // needs a refund target of the user's; without one it is on chain.
    // The Bark Vault pays over Lightning when a refund target is already
    // known (remembered, or a signed-in account's address); the quote screen
    // lets the user give one either way.
    const saleRefundTarget = useUsdtSwapStore((state) => state.saleRefundTarget);
    const arkRail = chooseArkDepositRail({
        lightningOffered: true,
        lightningRefundTarget: knownLightningRefundTarget({
            remembered: saleRefundTarget,
            prefill: lightningRefundPrefill({ strikeUsername: strikeMe?.username, coinosUsername: user?.username }),
        }),
    });

    const onContinue = async () => {
        if (!wallet || askingRef.current) return;
        if (!buying) {
            if (wallet === 'ark' || wallet === 'strike') {
                // The Bark Vault's and Strike's quote and payment are one
                // screen each, as QuoteConfirm is for a deposit: it books the
                // quote, prices the send and pays on one tap. Pushed, so this
                // screen's own params are not rewritten underneath it.
                if (!account) {
                    setProblem(loc.cypherbox.usdt_sale.no_tron_address);
                    return;
                }
                navigation.push('UsdtSwapConfirm', { direction, sendAmount, receiveAmount, rate, saleSource: wallet });
                return;
            }
            // The on-chain vaults sell through their own send. A refund goes
            // back to the wallet the bitcoin left, and CoinOS has no durable
            // address to send one to, so there is nothing to quote with.
            if (!isVaultPayoutWallet(wallet)) {
                setProblem(`Selling bitcoin from ${WALLET_LABEL[wallet]} is not available yet.`);
                return;
            }
            if (!account) {
                setProblem('Your USDT arrives in your Hot Vault, and this phone no longer has one.');
                return;
            }
            askingRef.current = true;
            setGettingInvoice(true);
            setProblem(null);
            try {
                // The runner takes the sale once the vault has broadcast, and
                // it holds one swap at a time. Better to say so now than after
                // the coins are out.
                await whenUsdtSwapStoreReady();
                if (!usdtSwapRunner.canStart()) {
                    setProblem('A swap is already under way. Open it from the USDT card and let it finish first.');
                    return;
                }
                const vaultIds = { hot: walletID, cold: coldStorageWalletID };
                const vaultWallet = findVaultWallet(wallet, wallets || [], vaultIds);
                if (!vaultWallet) {
                    setProblem(`This phone no longer has a ${WALLET_LABEL[wallet]}.`);
                    return;
                }
                // The refund has to land back in the vault the coins left.
                const refundAddress = await addressForVaultPayout(wallet, wallets || [], vaultIds);
                const prepared = await prepareBitcoinSale({
                    amountBtc: sendAmount,
                    settleAddress: account.address,
                    refundAddress,
                });
                const depositSats = new BigNumber(prepared.depositAmount)
                    .shiftedBy(8)
                    .integerValue(BigNumber.ROUND_CEIL)
                    .toNumber();
                // On to the swap's own capsule picker, which stays in this
                // flow: it lists the vault's capsules, checks they cover the
                // deposit, and hands the selection to the vault's send, the
                // only thing that spends coins. The amount is carried as exact
                // sats so nothing re-derives it from a rate.
                const sale: VaultSale = {
                    depositAddress: prepared.depositAddress,
                    depositSats,
                    settleUsd: prepared.settleAmount,
                    usdPerBtc: new BigNumber(prepared.settleAmount).dividedBy(prepared.depositAmount).toFixed(2),
                };
                // Booked for the confirm screen that broadcasts: it hands the
                // sale to the runner with the transaction id, and the
                // progress screen takes over from there.
                bookVaultSale({
                    prepared,
                    source: wallet,
                    request: { usdtAmount: prepared.settleAmount, destination: account.address },
                });
                navigation.push('UsdtSwapCapsules', { vault: wallet, sale, currency: 'USD' });
            } catch (error) {
                setProblem(
                    error instanceof Error && error.message
                        ? error.message
                        : 'Could not price this sale. Try again.',
                );
            } finally {
                askingRef.current = false;
                setGettingInvoice(false);
            }
            return;
        }
        askingRef.current = true;
        setGettingInvoice(true);
        setProblem(null);
        try {
            // Each wallet answers with the one thing a swap needs to pay it.
            // A Lightning wallet gives an invoice: open where its rail allows,
            // so the user's USDT stays the amount and the payout is what it
            // buys; sized from the Lightning route's pricing net of our fee
            // otherwise, and that swap is priced backwards from it. A vault
            // gives a receive address and no amount, so the USDT stays the
            // amount, exact_in.
            let destination: string;
            if (isLightningPayoutWallet(wallet)) {
                // A sized invoice carries the figure the review showed. Never
                // the card's rate: an invoice sized from that asked for more
                // than the USDT bought, and the quote then said the balance
                // did not cover it.
                let sats = 0;
                if (!openInvoice) {
                    if (!lightningFigures) {
                        setProblem('Could not price this swap. Try again.');
                        return;
                    }
                    if (!lightningFigures.invoiceSats) {
                        setProblem(describeSizedPayoutFloor(WALLET_LABEL[wallet], lightningFigures.floorUsdt).message);
                        return;
                    }
                    sats = lightningFigures.invoiceSats;
                }
                destination = (await invoiceForSwapPayout(wallet, sats)).bolt11;
            } else if (isVaultPayoutWallet(wallet)) {
                destination = await addressForVaultPayout(wallet, wallets || [], {
                    hot: walletID,
                    cold: coldStorageWalletID,
                });
            } else {
                setProblem(`Sending the bitcoin to your ${WALLET_LABEL[wallet]} is not available yet.`);
                return;
            }
            // The quote step takes it from here: it classifies the destination,
            // prices the swap and is the only path that books and pays. Pushed
            // rather than navigated, so this screen's own params are not
            // rewritten underneath it.
            navigation.push('UsdtSwapConfirm', { amount: sendAmount, destination, payoutWallet: wallet });
        } catch (error) {
            setProblem(
                error instanceof Error && error.message
                    ? error.message
                    : `Could not get a destination from your ${WALLET_LABEL[wallet]}.`,
            );
        } finally {
            askingRef.current = false;
            setGettingInvoice(false);
        }
    };

    return (
        <ScreenLayout disableScroll showToolbar isBackButton title="Review swap">
            <ScrollView style={styles.main} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
                <View style={review.amounts}>
                    <Amount label="YOU SEND" value={sendText} unit={sendAsset === 'USDT' ? USDT_ASSET_LABEL : sendAsset} sub={sendSub} />
                    <Text style={review.arrow}>{buying ? 'Buying bitcoin' : 'Selling bitcoin'}</Text>
                    <Amount label="YOU RECEIVE" value={receiveText} unit={receiveAsset === 'USDT' ? USDT_ASSET_LABEL : receiveAsset} sub={receiveSub} />
                    {!!rateLine && <Text style={review.rateLine}>{rateLine}</Text>}
                    {lightningFigures?.atLeastSats && (
                        <Text style={review.rateLine}>{loc.cypherbox.usdt_sale.open_invoice_note}</Text>
                    )}
                    {lightningWallet && !openInvoice && !!lightningFigures?.invoiceSats && (
                        <Text style={review.rateLine}>
                            {`Written on your ${WALLET_LABEL[lightningWallet]}'s invoice. The quote works out the USDT you send from it, about what you entered.`}
                        </Text>
                    )}
                </View>

                {fees ? (
                    <View style={review.section}>
                        <Text style={review.sectionTitle}>FEES</Text>
                        <FeeRow label="Fee, taken from what you send" value={fees.total} />
                        {smallSwap && (
                            <View style={review.advice}>
                                <Text bold style={review.adviceTitle}>
                                    {`Better value from ${formatUsdtExact(RECOMMENDED_SWAP_USDT)} USDT up`}
                                </Text>
                                <Text style={review.adviceBody}>
                                    The Tron network cost is the same whatever you send, so on a swap this size
                                    it is most of what you pay. This one still goes through.
                                </Text>
                            </View>
                        )}
                    </View>
                ) : (
                    <View style={review.section}>
                        <Text style={review.sectionTitle}>FEES</Text>
                        <Text style={review.feeLabel}>
                            Fees are included in the rate above. The quote states them exactly before you pay.
                        </Text>
                    </View>
                )}

                {available.length > 0 ? (
                    <WalletPicker
                        title={pickerTitle}
                        available={available}
                        selected={wallet && available.includes(wallet) ? wallet : null}
                        onSelect={setWallet}
                    />
                ) : (
                    <View style={review.section}>
                        <Text style={review.sectionTitle}>{pickerTitle}</Text>
                        <Text style={review.feeLabel}>
                            {!buying && saleCandidates.length > 0
                                ? loc.cypherbox.usdt_sale.no_source_with_enough
                                : 'This phone has no bitcoin wallet to use yet. Create a vault or connect an account first.'}
                        </Text>
                    </View>
                )}
                {hiddenForBalance && available.length > 0 && (
                    <Text style={review.feeLabel}>{loc.cypherbox.usdt_sale.hidden_sources}</Text>
                )}
                {!buying && wallet === 'ark' && available.includes('ark') && (
                    <Text style={[review.feeLabel, review.railNote]}>
                        {arkRail === 'lightning'
                            ? loc.cypherbox.usdt_sale.ark_rail_lightning_note
                            : loc.cypherbox.usdt_sale.ark_rail_onchain_note}
                    </Text>
                )}
                {!buying && wallet === 'strike' && available.includes('strike') && (
                    <Text style={[review.feeLabel, review.railNote]}>{loc.cypherbox.usdt_sale.strike_rail_note}</Text>
                )}
                {buying && wallet === 'ark' && available.includes('ark') && (
                    <Text style={[review.feeLabel, review.railNote]}>{loc.cypherbox.usdt_sale.bark_payout_note}</Text>
                )}
                {buying && !!wallet && isVaultPayoutWallet(wallet) && available.includes(wallet) && (
                    <Text style={[review.feeLabel, review.railNote]}>
                        {wallet === 'cold'
                            ? loc.cypherbox.usdt_sale.cold_payout_note
                            : String(loc.formatString(loc.cypherbox.usdt_sale.vault_payout_note, { wallet: loc.cypherbox.usdt_sale.wallet_hot }))}
                    </Text>
                )}

                {!buying && (
                    <View style={review.section}>
                        <Text style={review.sectionTitle}>TO YOUR USDT TRON ADDRESS</Text>
                        <View style={review.addressBox}>
                            <Text style={review.addressValue}>
                                {account?.address ?? 'No Tron address on this phone.'}
                            </Text>
                        </View>
                    </View>
                )}
            </ScrollView>

            <View style={styles.footer}>
                {problem || lightningFloor ? (
                    <Text style={[styles.caution, review.problem]}>{problem ?? lightningFloor}</Text>
                ) : (
                    <Text style={styles.caution}>
                        These figures are indicative. You see the exact amounts in the quote before anything is sent.
                    </Text>
                )}
                {gettingInvoice ? (
                    <ActivityIndicator size="small" color={colors.usdt.light} />
                ) : (
                    <GradientButton
                        style={styles.button}
                        title="Continue"
                        disabled={!wallet || !available.includes(wallet) || pricingLightning || !!lightningFloor}
                        onPress={() => void onContinue()}
                        colors_={[colors.usdt.gradient1, colors.usdt.gradient2]}
                    />
                )}
            </View>
        </ScreenLayout>
    );
}
