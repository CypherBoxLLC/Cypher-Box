import React, { useEffect } from "react";
import { StyleSheet } from "react-native";
import Animated, {
    Easing,
    cancelAnimation,
    useAnimatedStyle,
    useSharedValue,
    withRepeat,
    withSequence,
    withTiming,
} from "react-native-reanimated";

import { colors } from "@Cypher/style-guide";

type Props = {
    /** The frame's outer size, which this outline matches. */
    readonly height: number;
    readonly width: number;
    /** The frame's corner radius. */
    readonly radius: number;
};

/** One breath: up over this long, then down over the same. */
const BREATH_MS = 1100;
const DIM = 0.18;

/**
 * A slow pulse around the USDT card while a swap is under way.
 *
 * A swap that leaves its progress screen carries on for minutes to an hour,
 * and until now only a line of text on the card said so. The outline breathes
 * so the eye catches it from the carousel, and it is gone the moment the swap
 * ends: the card renders it only while the stored swap is still moving. An
 * outline, not a fill, so the card stays what it was underneath.
 */
export default function PulseFrame({ height, width, radius }: Props) {
    const glow = useSharedValue(DIM);

    useEffect(() => {
        glow.value = withRepeat(
            withSequence(
                withTiming(1, { duration: BREATH_MS, easing: Easing.inOut(Easing.ease) }),
                withTiming(DIM, { duration: BREATH_MS, easing: Easing.inOut(Easing.ease) }),
            ),
            -1,
            false,
        );
        return () => cancelAnimation(glow);
    }, [glow]);

    const animated = useAnimatedStyle(() => ({ opacity: glow.value }));

    return (
        <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.outline, { height, width, borderRadius: radius }, animated]}
        />
    );
}

const styles = StyleSheet.create({
    outline: {
        position: 'absolute',
        top: 0,
        left: 0,
        borderWidth: 2,
        borderColor: colors.usdt.light,
    },
});
