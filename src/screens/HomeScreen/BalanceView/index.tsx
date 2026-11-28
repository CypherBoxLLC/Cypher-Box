import { Text } from "@Cypher/component-library";
import loc from "../../../../loc";
import { dispatchNavigate } from "@Cypher/helpers";
import useAuthStore from "@Cypher/stores/authStore";
import { colors, shadow, widths } from "@Cypher/style-guide";
import React from "react";
import { I18nManager, Pressable, StyleSheet, TouchableOpacity, View } from "react-native";
import { Icon } from "react-native-elements";
import styles from "../styles";
import { GradientView } from "@Cypher/components";
import BalancePrivacyButton from "@Cypher/components/BalancePrivacyButton";
import { maskAmount } from "@Cypher/helpers/hiddenAmount";
import { useBalancesHidden } from "@Cypher/stores/balancePrivacy";

type CarouselKind = 'fiat' | 'lightning' | 'ark' | 'usdt';

interface Props {
    balance: any
    convertedRate: any
    onAddAccount?: () => void
    showAddAccount?: boolean
    carouselPage?: number
    carouselTotal?: number
    /** Per-page kind, in carousel order. Drives the per-dot color. */
    carouselKinds?: CarouselKind[]
    /** Tap handler on a dot — HomeScreen wires this to WalletsView.snapTo. */
    onDotPress?: (index: number) => void
}

// Brand color per wallet kind. Inactive dots dim to ~40% opacity of the same
// hue so the active dot stays visually distinct without losing the color cue.
const DOT_COLOR: Record<CarouselKind, string> = {
    fiat: colors.green,
    lightning: colors.pink.light,
    ark: colors.ark.light,
    usdt: colors.usdt.light,
};

export default React.memo(function BalanceView({ balance, convertedRate, onAddAccount, showAddAccount, carouselPage = 0, carouselTotal = 0, carouselKinds = [], onDotPress }: Props) {
    // Shown until the logo button hides them, and then hidden until it is tapped again, across relaunches
    // (see useBalancesHidden).
    const balancesHidden = useBalancesHidden();
    const toggleBalancesHidden = useAuthStore(s => s.toggleBalancesHidden);
    return (
        <View style={[styles.innerContainer]} >
            <View
                style={StyleSheet.flatten([styles.shadowTopBottom2])}
            >
                <Text subHeader bold amount style={styles.price} testID="home-total-balance">
                    {balancesHidden ? maskAmount(balance) : balance}
                </Text>
                <Text bold style={styles.priceusd} testID="home-total-fiat">
                    {balancesHidden ? maskAmount(convertedRate) : convertedRate}
                </Text>

                <View style={privacyStyles.slot}>
                    <BalancePrivacyButton hidden={balancesHidden} onPress={toggleBalancesHidden} />
                </View>

                {showAddAccount && onAddAccount && (
                    // White pill (was pink) with a real pressed state —
                    // Pressable lets us swap styles per-press, so the
                    // button visibly depresses (slight scale-down + dim
                    // bg + shrunk shadow) while the user's thumb is on
                    // it, then springs back on release. Tactile feel.
                    <View style={I18nManager.isRTL ? addWalletStyles.rowRtl : addWalletStyles.row}>
                        <Pressable
                            onPress={onAddAccount}
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'center',
                                paddingHorizontal: 12,
                                paddingVertical: 6,
                                borderRadius: 16,
                                borderWidth: 1,
                                borderColor: pressed ? '#000000' : '#D4D4D4',
                                // Full inversion on press: white→black bg
                                // gives a clear "I'm being touched" cue
                                // (text/icon flip to white below).
                                backgroundColor: pressed ? '#000000' : '#FFFFFF',
                                transform: [{ scale: pressed ? 0.94 : 1 }],
                                shadowColor: '#000',
                                shadowOffset: { width: 0, height: pressed ? 1 : 3 },
                                shadowOpacity: pressed ? 0.2 : 0.5,
                                shadowRadius: pressed ? 1.5 : 4,
                                elevation: pressed ? 2 : 5,
                            })}
                        >
                            {({ pressed }) => (
                                <>
                                    <Icon
                                        name="plus"
                                        type="feather"
                                        color={pressed ? '#FFFFFF' : '#000000'}
                                        size={14}
                                        containerStyle={{ marginRight: 4 }}
                                    />
                                    <Text bold style={{ color: pressed ? '#FFFFFF' : '#000000', fontSize: 12, letterSpacing: 0.3 }}>
                                        {loc.cypherbox.home.add_wallet}
                                    </Text>
                                </>
                            )}
                        </Pressable>
                    </View>
                )}

                {carouselTotal > 1 && (
                    // Absolutely-anchored to the bottom of the black box so
                    // the dots stay inside its 128pt fixed height. Using flow
                    // layout pushed them outside the box visually because the
                    // price + "Add wallet" pill already fill the inner space.
                    <View style={{ position: 'absolute', left: 0, right: 0, bottom: 8, flexDirection: 'row', justifyContent: 'center', alignItems: 'center' }}>
                        {Array.from({ length: carouselTotal }).map((_, i) => {
                            // Fall back to 'lightning' (pink) if kinds didn't
                            // arrive yet — better than a flash of grey.
                            const kind: CarouselKind = carouselKinds[i] ?? 'lightning';
                            const baseColor = DOT_COLOR[kind];
                            const isActive = i === carouselPage;
                            return (
                                <TouchableOpacity
                                    key={i}
                                    onPress={() => onDotPress?.(i)}
                                    activeOpacity={0.6}
                                    // Generous hit slop — the dot itself is
                                    // 28×6, too small for a comfortable tap.
                                    hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
                                    style={{ marginHorizontal: 3 }}
                                >
                                    <View
                                        style={{
                                            width: 28,
                                            height: 6,
                                            borderRadius: 3,
                                            backgroundColor: baseColor,
                                            opacity: isActive ? 1 : 0.4,
                                        }}
                                    />
                                </TouchableOpacity>
                            );
                        })}
                    </View>
                )}

            </View>
        </View>
    )
})

const privacyStyles = StyleSheet.create({
    // Top corner across from the total: right in English, left in Arabic.
    slot: {
        position: 'absolute',
        top: 12,
        end: 12,
        zIndex: 11,
    },
});

const addWalletStyles = StyleSheet.create({
    row: {
        alignItems: 'flex-end',
        paddingRight: 15,
        paddingTop: 6,
        zIndex: 10,
    },
    // on the right in Arabic too, under the balance, which starts on the right there (flex-end would be the left)
    rowRtl: {
        alignItems: 'flex-start',
        paddingStart: 15,
        paddingTop: 6,
        zIndex: 10,
    },
});
