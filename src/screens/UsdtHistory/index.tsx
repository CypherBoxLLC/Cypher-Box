import Clipboard from "@react-native-clipboard/clipboard";
import React, { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, RefreshControl, TouchableOpacity, View } from "react-native";
import SimpleToast from "react-native-simple-toast";

import { ScreenLayout, Text } from "@Cypher/component-library";
import { dispatchNavigate } from "@Cypher/helpers";
import { getTronUsdtTransfers, type TronUsdtTransfer } from "@Cypher/api/tronAPIs";
import { resolveHotVaultTronAccount } from "@Cypher/services/tron/account";
import { USDT_ASSET_LABEL } from "@Cypher/services/tron/constants";
import { formatUsdtExact } from "@Cypher/services/tron/format";
import {
    type UsdtHistoryEntry,
    buildUsdtHistory,
    dayLabel,
    shortId,
} from "@Cypher/services/tron/history";
import { satsFromBitcoin } from "@Cypher/services/tron/swapConvert";
import { saleSourceName } from "@Cypher/services/tron/swapMessages";
import useAuthStore from "@Cypher/stores/authStore";
import useUsdtHistoryStore from "@Cypher/stores/usdtHistoryStore";
import useUsdtSwapStore from "@Cypher/stores/usdtSwapStore";
import { colors } from "@Cypher/style-guide";

import { BlueStorageContext } from "../../../blue_modules/storage-context";
import styles from "./styles";

/** What a row says on its right, and in which colour. */
function amountOf(entry: UsdtHistoryEntry): { text: string; style: any } {
    switch (entry.kind) {
        case 'received':
            return { text: `+${formatUsdtExact(entry.amount)} USDT`, style: styles.amountIn };
        case 'sent':
            return { text: `-${formatUsdtExact(entry.amount)} USDT`, style: styles.amountOut };
        case 'swap':
            if (entry.sale) {
                // A sale brings USDT in. Until it lands the figure is the quote's.
                if (entry.status === 'pending') return { text: `~${formatUsdtExact(entry.amount)} USDT`, style: styles.amountPending };
                return entry.status === 'settled'
                    ? { text: `+${formatUsdtExact(entry.amount)} USDT`, style: styles.amountIn }
                    : { text: `${satsFromBitcoin(entry.sale.btcAmount)} sats`, style: styles.amountOut };
            }
            return {
                text:
                    entry.settleAmount !== null
                        ? `+${satsFromBitcoin(entry.settleAmount)} sats`
                        : `-${formatUsdtExact(entry.amount)} USDT`,
                style: entry.settleAmount !== null ? styles.amountSwap : styles.amountOut,
            };
    }
}

/** The line under the title: who, or what became of it. */
function detailOf(entry: UsdtHistoryEntry): string {
    switch (entry.kind) {
        case 'received':
            return `From ${shortId(entry.counterparty)}`;
        case 'sent':
            return `To ${shortId(entry.counterparty)}`;
        case 'swap':
            switch (entry.status) {
                case 'pending':
                    return entry.sale
                        ? `Your ${saleSourceName(entry.sale.source)} paid ${satsFromBitcoin(entry.sale.btcAmount)} sats. Waiting for Flashnet to deliver the USDT. Tap to follow it.`
                        : 'Waiting for Flashnet. Tap to follow it.';
                case 'settled':
                    return entry.sale
                        ? `${formatUsdtExact(entry.amount)} USDT for ${entry.sale.btcAmount} BTC from your ${saleSourceName(entry.sale.source)}`
                        : `${formatUsdtExact(entry.amount)} USDT to ${shortId(entry.settleAddress)}`;
                case 'refunded':
                    return entry.sale
                        ? `Bitcoin returned to your ${saleSourceName(entry.sale.source)}, less fees already paid`
                        : 'Returned to your wallet, less fees already paid';
                case 'expired':
                    return 'Did not complete in time';
                default:
                    return 'Failed at the venue';
            }
    }
}

function titleOf(entry: UsdtHistoryEntry): string {
    if (entry.kind === 'received') return 'Received';
    if (entry.kind === 'sent') return 'Sent';
    if (entry.settleNetwork === 'tron') return 'Swapped from bitcoin';
    return entry.settleNetwork === 'bitcoin' ? 'Swapped to bitcoin' : 'Swapped to Lightning';
}

/**
 * Everything this wallet's USDT has done.
 *
 * Two sources, merged by services/tron/history: TronGrid's index of TRC-20
 * transfers, which is the record of what moved and survives a reinstall, and
 * the log of finished swaps, because a swap's bitcoin side never touches Tron
 * and the chain alone would show only USDT leaving for an address.
 *
 * Read only. Nothing here can spend, so a stale or partial reading is a
 * cosmetic problem rather than a dangerous one, which is why a failed load
 * shows what it has and offers a pull to refresh rather than blocking.
 */
export default function UsdtHistory() {
    const { walletID } = useAuthStore();
    const { wallets } = useContext(BlueStorageContext);
    const swaps = useUsdtHistoryStore((s) => s.swaps);
    // The one swap under way, listed as pending so a sale whose bitcoin has
    // left the Bark Vault is never missing from here while Flashnet works.
    const underway = useUsdtSwapStore((s) => s.record);

    // Memoised: the derivation runs BIP39's PBKDF2 over 2048 rounds.
    const account = useMemo(() => resolveHotVaultTronAccount(wallets, walletID), [wallets, walletID]);
    const address = account?.address ?? null;

    const [transfers, setTransfers] = useState<TronUsdtTransfer[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [refreshing, setRefreshing] = useState(false);

    const load = useCallback(
        async (isRefresh: boolean) => {
            if (!address) return;
            if (isRefresh) setRefreshing(true);
            setFailed(false);
            try {
                setTransfers(await getTronUsdtTransfers(address));
            } catch {
                // Whatever was already read stays on screen: a list that
                // empties itself on a flaky network reads as lost money.
                setFailed(true);
            } finally {
                if (isRefresh) setRefreshing(false);
            }
        },
        [address],
    );

    useEffect(() => {
        void load(false);
    }, [load]);

    const entries = useMemo(
        () => (address ? buildUsdtHistory(address, transfers ?? [], swaps, underway) : []),
        [address, transfers, swaps, underway],
    );

    const copy = (value: string, what: string) => {
        Clipboard.setString(value);
        SimpleToast.show(`${what} copied`, SimpleToast.SHORT);
    };

    const renderItem = ({ item, index }: { item: UsdtHistoryEntry; index: number }) => {
        const amount = amountOf(item);
        const day = dayLabel(item.atMs);
        const newDay = index === 0 || dayLabel(entries[index - 1].atMs) !== day;
        const pending = item.kind === 'swap' && item.status === 'pending';
        const onPress = pending
            ? () => dispatchNavigate('UsdtSwapProgress')
            : item.txID
              ? () => copy(item.txID!, 'Transaction id')
              : undefined;
        return (
            <View>
                {newDay && <Text style={styles.day}>{day}</Text>}
                <TouchableOpacity
                    style={styles.row}
                    activeOpacity={onPress ? 0.7 : 1}
                    onPress={onPress}
                    accessibilityRole="button"
                >
                    <View style={styles.rowLeft}>
                        <Text bold style={styles.rowTitle}>{titleOf(item)}</Text>
                        <Text style={styles.rowDetail} numberOfLines={1}>{detailOf(item)}</Text>
                    </View>
                    <Text bold style={[styles.amount, amount.style]}>{amount.text}</Text>
                </TouchableOpacity>
            </View>
        );
    };

    // A pending swap is shown at once, ahead of the chain read.
    const loading = transfers === null && !failed && entries.length === 0;

    return (
        <ScreenLayout disableScroll showToolbar isBackButton title={`${USDT_ASSET_LABEL} history`}>
            {loading ? (
                <View style={styles.center}>
                    <ActivityIndicator size="large" color={colors.usdt.light} />
                </View>
            ) : (
                <FlatList
                    style={styles.list}
                    contentContainerStyle={styles.listContent}
                    data={entries}
                    keyExtractor={(e) => e.id}
                    renderItem={renderItem}
                    showsVerticalScrollIndicator={false}
                    refreshControl={
                        <RefreshControl
                            refreshing={refreshing}
                            onRefresh={() => void load(true)}
                            tintColor={colors.usdt.light}
                        />
                    }
                    ListHeaderComponent={
                        failed ? (
                            <Text style={styles.problem}>
                                Could not read your latest transfers. Pull down to try again.
                            </Text>
                        ) : null
                    }
                    ListEmptyComponent={
                        <View style={styles.center}>
                            <Text style={styles.empty}>Nothing yet</Text>
                            <Text style={styles.emptyDetail}>
                                {account
                                    ? 'USDT you receive, send or swap will be listed here.'
                                    : 'Your USDT comes from your Hot Vault, and this phone no longer has one.'}
                            </Text>
                        </View>
                    }
                />
            )}
        </ScreenLayout>
    );
}
