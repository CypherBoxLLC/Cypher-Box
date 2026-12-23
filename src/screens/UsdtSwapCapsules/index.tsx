import { useRoute } from "@react-navigation/native";
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Platform, TouchableOpacity, View } from "react-native";

import { ScreenLayout, Text } from "@Cypher/component-library";
import { GradientButton, VaultCapsules } from "@Cypher/components";
import { dispatchNavigate, groupThousands } from "@Cypher/helpers";
import { formatCapsuleAmount } from "@Cypher/helpers/bitcoinUnits";
import { formatUsdtAmount } from "@Cypher/services/tron/format";
import useAuthStore from "@Cypher/stores/authStore";
import { colors } from "@Cypher/style-guide";
import rtl from "@Cypher/style-guide/rtl";

import { BlueStorageContext } from "../../../blue_modules/storage-context";
import BottomModal from "../../../components/BottomModal";
import { useTheme } from "../../../components/themes";
import loc from "../../../loc";
import { OutputModalContent } from "../../../screen/send/coinControl";
import ListView from "../HotStorageVault/ListView";
import vaultStyles from "../HotStorageVault/styles";
import { findVaultWallet, type VaultPayoutWallet } from "../UsdtSwapConfirm/vaultPayout";
import { capsulesDataFor, sortForPicker, summarizeCoverage, toggleId, type VaultSale } from "./coverage";
import styles from "./styles";

/** How long to wait for the vault's server before showing what the wallet already knows. */
const FETCH_TIMEOUT_MS = 10_000;

export type UsdtSwapCapsulesParams = {
    /** Which vault the bitcoin leaves. */
    readonly vault: VaultPayoutWallet;
    /** The sale SwapReview priced. */
    readonly sale: VaultSale;
    /** The fiat the vault screens show, 'USD' for a sale. */
    readonly currency?: string;
};

/**
 * Selling bitcoin for USDT, the step between the review and the vault send:
 * which capsules pay it.
 *
 * The review priced the sale and knows the vault; this screen lists that
 * vault's capsules, adds up the ticked ones against the sats the quote needs,
 * says what is still missing, and goes on only once they cover it. It stays
 * inside the swap flow: the vault's own screen, with its tabs and its four
 * other send paths, is never opened.
 *
 * It spends nothing. Next hands the selection to the ColdStorage review with
 * the deposit as exact sats, the same way the vault's own Send does, so the
 * fee pricing, change routing and broadcast stay in the one place that already
 * does them.
 *
 * Frozen capsules are left out of the list, as the vault's Capsules tab leaves
 * them out: a sale should not spend a coin the user set aside.
 */
export default function UsdtSwapCapsules() {
    const { vault, sale, currency = 'USD' } = useRoute().params as UsdtSwapCapsulesParams;
    const { colors: themeColors } = useTheme();
    const { walletID, coldStorageWalletID } = useAuthStore();
    const { wallets, saveToDisk, sleep } = useContext(BlueStorageContext);

    const vaultTab = vault === 'cold';
    const vaultName = vaultTab ? loc.cypherbox.vault.cold_storage.cold_vault : loc.cypherbox.vault.cold_storage.hot_vault;
    const wallet = useMemo(
        () => findVaultWallet(vault, wallets || [], { hot: walletID, cold: coldStorageWalletID }),
        [vault, wallets, walletID, coldStorageWalletID],
    );

    const [loading, setLoading] = useState(true);
    /** The server did not answer in time: what is listed is what the wallet last saw. */
    const [stale, setStale] = useState(false);
    const [utxo, setUtxo] = useState<any[]>([]);
    const [frozenCount, setFrozenCount] = useState(0);
    const [ids, setIds] = useState<string[]>([]);
    const [output, setOutput] = useState<any>();
    const alive = useRef(true);

    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);

    const readCapsules = useCallback(() => {
        if (!wallet) return;
        const spendable = sortForPicker(wallet.getUtxo(true));
        setUtxo(spendable);
        setFrozenCount(Math.max(0, wallet.getUtxo(false).length - spendable.length));
        // A capsule spent or frozen since the last read drops out of the selection.
        setIds((cur) => cur.filter((id) => spendable.some((u: any) => `${u.txid}:${u.vout}` === id)));
    }, [wallet]);

    const load = useCallback(async () => {
        if (!wallet) return;
        setLoading(true);
        setStale(false);
        let answered = false;
        try {
            // Raced with a timeout, as the Capsules tab does, so a slow server
            // shows what the wallet already knows instead of a spinner forever.
            answered = (await Promise.race([wallet.fetchUtxo().then(() => true), sleep(FETCH_TIMEOUT_MS).then(() => false)])) === true;
        } catch (e) {
            console.log('UsdtSwapCapsules: fetchUtxo failed', e);
        }
        if (!alive.current) return;
        readCapsules();
        setStale(!answered);
        setLoading(false);
    }, [wallet, sleep, readCapsules]);

    useEffect(() => {
        void load();
    }, [load]);

    const coverage = useMemo(() => summarizeCoverage(utxo, ids, sale.depositSats), [utxo, ids, sale.depositSats]);
    const ticked = useMemo(() => capsulesDataFor(utxo, ids), [utxo, ids]);
    const neededText = groupThousands(sale.depositSats);

    const onTick = useCallback((id: string) => setIds((cur) => toggleId(cur, id)), []);

    const onNext = () => {
        if (!wallet || !coverage.canContinue) return;
        const capsulesData = capsulesDataFor(utxo, ids);
        const capsuleTotal = coverage.tickedSats;
        const total = (capsuleTotal / 100_000_000).toFixed(8);
        // Into the vault's own send, which is the only thing that spends
        // coins. The amount rides as exact sats so nothing re-derives it from
        // a rate, and the deposit address is the destination. No `title`: that
        // flag makes the review ask for the address to be checked on a signing
        // device, which a Hot Vault has not got and a Flashnet address cannot
        // be checked on anyway.
        dispatchNavigate('ColdStorage', {
            wallet,
            currency,
            utxo,
            ids,
            capsulesData,
            capsuleTotal,
            vaultTab,
            matchedRate: sale.usdPerBtc,
            maxUSD: total,
            isMaxEdit: false,
            inUSD: sale.settleUsd,
            total,
            to: sale.depositAddress,
            exactSats: sale.depositSats,
            vaultSend: true,
        });
    };

    const renderOutputModalContent = () => {
        const frozen = !!wallet?.getUTXOMetadata(output.txid, output.vout).frozen;
        const setFrozen = (value: boolean) => {
            wallet?.setUTXOMetadata(output.txid, output.vout, { frozen: value });
            void saveToDisk();
            readCapsules();
        };
        return (
            <OutputModalContent
                output={output}
                wallet={wallet}
                onUseCoin={(u: any[]) => {
                    onTick(`${u[0].txid}:${u[0].vout}`);
                    setOutput(undefined);
                }}
                frozen={frozen}
                setFrozen={setFrozen}
                vaultTab={vaultTab}
            />
        );
    };

    const renderState = () => {
        if (loading) {
            return (
                <View style={styles.state}>
                    <ActivityIndicator color={colors.white} />
                    <Text style={styles.stateText}>{loc.formatString(loc.cypherbox.usdt_swap.capsules.loading, { vault: vaultName })}</Text>
                </View>
            );
        }
        if (!wallet) {
            return (
                <View style={styles.state}>
                    <Text style={[styles.stateText, styles.stateProblem]}>
                        {loc.formatString(loc.cypherbox.usdt_swap.capsules.unreadable, { vault: vaultName })}
                    </Text>
                </View>
            );
        }
        if (utxo.length === 0) {
            // A vault with a balance but no capsule to show was not read, not empty.
            const unread = stale || Number(wallet.getBalance?.() || 0) > 0;
            return (
                <View style={styles.state}>
                    <Text style={unread ? [styles.stateText, styles.stateProblem] : styles.stateText}>
                        {loc.formatString(unread ? loc.cypherbox.usdt_swap.capsules.unreadable : loc.cypherbox.usdt_swap.capsules.empty, { vault: vaultName })}
                    </Text>
                    <TouchableOpacity accessibilityRole="button" style={styles.checkAgain} onPress={() => void load()}>
                        <Text style={styles.checkAgainText}>{loc.cypherbox.usdt_swap.capsules.check_again}</Text>
                    </TouchableOpacity>
                </View>
            );
        }
        return null;
    };

    const state = renderState();

    return (
        <ScreenLayout disableScroll showToolbar isBackButton title={loc.cypherbox.usdt_swap.capsules.title}>
            <View style={styles.flex}>
                <Text style={styles.intro}>{loc.formatString(loc.cypherbox.usdt_swap.capsules.intro, { vault: vaultName })}</Text>
                <View style={styles.saleBox}>
                    <Text bold style={[styles.saleLine, rtl.ltrText]}>
                        {loc.formatString(loc.cypherbox.usdt_swap.capsules.sends, { sats: neededText })}
                    </Text>
                    <Text style={styles.saleSub}>
                        {loc.formatString(loc.cypherbox.usdt_swap.capsules.receives, { usdt: formatUsdtAmount(sale.settleUsd) })}
                    </Text>
                </View>

                {state ?? (
                    <>
                        {!coverage.vaultCanCover && (
                            <Text style={[styles.frozenNote, styles.stateProblem]}>
                                {loc.formatString(loc.cypherbox.usdt_swap.capsules.too_little, {
                                    vault: vaultName,
                                    have: groupThousands(coverage.vaultSats),
                                    need: neededText,
                                })}
                            </Text>
                        )}
                        {frozenCount > 0 && (
                            <Text style={styles.frozenNote}>
                                {loc.formatString(loc.cypherbox.usdt_swap.capsules.frozen_hidden, { count: frozenCount })}
                            </Text>
                        )}
                        <View style={vaultStyles.titleStyle}>
                            <Text bold style={vaultStyles.coin}>{loc.cypherbox.vault.storage_vault.capsules.column_capsules}</Text>
                            <Text bold style={vaultStyles.size}>{loc.cypherbox.vault.storage_vault.capsules.column_size}</Text>
                            <Text bold style={vaultStyles.label}>{loc.cypherbox.vault.storage_vault.capsules.column_label}</Text>
                            <Text bold style={vaultStyles.select}>{loc.cypherbox.vault.storage_vault.capsules.column_select}</Text>
                        </View>
                        <View style={vaultStyles.border} />
                        <FlatList
                            data={utxo}
                            keyExtractor={(item: any) => `${item.txid}:${item.vout}`}
                            showsVerticalScrollIndicator={false}
                            style={styles.list}
                            renderItem={({ item }) => (
                                <ListView wallet={wallet} item={item} onPress={onTick} handleChoose={setOutput} ids={ids} vaultTab={vaultTab} />
                            )}
                        />
                    </>
                )}

                <View style={styles.selected}>
                    <Text bold style={styles.selectedTitle}>{loc.cypherbox.vault.cold_storage.capsules_selected}</Text>
                    {ticked.length > 0 ? (
                        ticked.map((item) => (
                            <View key={item.id} style={styles.capsuleRow}>
                                <View style={styles.capsuleThumb}>
                                    <VaultCapsules item={item.value} />
                                </View>
                                <Text style={[styles.capsuleAmount, { color: vaultTab ? colors.coldGreen : colors.green }, rtl.ltrText]}>
                                    {formatCapsuleAmount(item.value)}
                                </Text>
                            </View>
                        ))
                    ) : (
                        <Text style={styles.selectedEmpty}>{loc.cypherbox.usdt_swap.capsules.none_ticked}</Text>
                    )}
                    <Text bold style={[styles.totalLine, rtl.ltrText]}>
                        {loc.formatString(loc.cypherbox.vault.cold_storage.total, { amount: `${groupThousands(coverage.tickedSats)} sats` })}
                    </Text>
                    {coverage.covered && coverage.tickedCount > 0 ? (
                        <Text style={styles.coveredLine}>{loc.formatString(loc.cypherbox.usdt_swap.capsules.covered, { vault: vaultName })}</Text>
                    ) : (
                        <Text style={[styles.missingLine, rtl.ltrText]}>
                            {loc.formatString(loc.cypherbox.usdt_swap.capsules.missing, { sats: groupThousands(coverage.missingSats) })}
                        </Text>
                    )}
                </View>

                <View style={styles.footer}>
                    <GradientButton
                        style={styles.button}
                        title={loc.cypherbox.vault.cold_storage.next}
                        disabled={!coverage.canContinue}
                        onPress={onNext}
                        colors_={[colors.usdt.gradient1, colors.usdt.gradient2]}
                    />
                </View>
            </View>

            <BottomModal
                isVisible={Boolean(output)}
                onClose={() => {
                    Keyboard.dismiss();
                    setOutput(undefined);
                }}
            >
                <KeyboardAvoidingView enabled={!(Platform as any).isPad} behavior={Platform.OS === 'ios' ? 'position' : undefined}>
                    <View style={[vaultStyles.modalContent, { backgroundColor: themeColors.elevated }]}>{output && wallet && renderOutputModalContent()}</View>
                </KeyboardAvoidingView>
            </BottomModal>
        </ScreenLayout>
    );
}
