import { colors } from "@Cypher/style-guide";
import { StyleSheet, TextStyle, ViewStyle } from "react-native";

interface Style {
    flex: ViewStyle;
    intro: TextStyle;
    saleBox: ViewStyle;
    saleLine: TextStyle;
    saleSub: TextStyle;
    state: ViewStyle;
    stateText: TextStyle;
    stateProblem: TextStyle;
    checkAgain: ViewStyle;
    checkAgainText: TextStyle;
    frozenNote: TextStyle;
    list: ViewStyle;
    selected: ViewStyle;
    selectedTitle: TextStyle;
    capsuleRow: ViewStyle;
    capsuleThumb: ViewStyle;
    capsuleAmount: TextStyle;
    selectedEmpty: TextStyle;
    totalLine: TextStyle;
    missingLine: TextStyle;
    coveredLine: TextStyle;
    footer: ViewStyle;
    button: ViewStyle;
}

export default StyleSheet.create<Style>({
    flex: {
        flex: 1,
    },
    intro: {
        marginHorizontal: 20,
        marginTop: 6,
        fontSize: 14,
        lineHeight: 20,
        color: colors.gray.light,
    },
    /** What the sale needs, outlined in the asset's colour, no fill. */
    saleBox: {
        marginHorizontal: 20,
        marginTop: 10,
        marginBottom: 6,
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderWidth: 1.5,
        borderColor: colors.usdt.light,
        borderRadius: 14,
    },
    saleLine: {
        fontSize: 16,
        lineHeight: 22,
        color: colors.white,
    },
    saleSub: {
        marginTop: 2,
        fontSize: 13,
        lineHeight: 18,
        color: colors.usdt.light,
    },
    state: {
        marginTop: 30,
        marginHorizontal: 30,
        alignItems: 'center',
    },
    stateText: {
        marginTop: 12,
        fontSize: 14,
        lineHeight: 20,
        textAlign: 'center',
        color: colors.gray.light,
    },
    stateProblem: {
        color: colors.redLight,
    },
    checkAgain: {
        marginTop: 14,
        paddingVertical: 8,
        paddingHorizontal: 18,
        borderWidth: 1,
        borderColor: colors.usdt.light,
        borderRadius: 14,
    },
    checkAgainText: {
        fontSize: 13,
        color: colors.usdt.light,
    },
    frozenNote: {
        marginHorizontal: 20,
        marginTop: 6,
        fontSize: 12,
        color: '#AAAAAA',
    },
    list: {
        marginTop: 6,
    },
    /** The ticked capsules, as the vault review draws them. */
    selected: {
        paddingTop: 10,
        paddingHorizontal: 20,
        borderTopWidth: 0.5,
        borderTopColor: '#5E5E5E',
    },
    selectedTitle: {
        fontSize: 16,
    },
    capsuleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        marginTop: 6,
    },
    capsuleThumb: {
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
        width: 64,
        marginRight: 2,
        marginLeft: 2,
    },
    capsuleAmount: {
        fontSize: 11,
        marginLeft: 8,
    },
    selectedEmpty: {
        marginTop: 6,
        fontSize: 12,
        color: '#AAAAAA',
    },
    totalLine: {
        marginTop: 8,
        fontSize: 13,
        color: colors.white,
    },
    missingLine: {
        marginTop: 2,
        fontSize: 13,
        color: colors.redLight,
    },
    coveredLine: {
        marginTop: 2,
        fontSize: 12,
        lineHeight: 17,
        color: colors.usdt.light,
    },
    footer: {
        paddingTop: 10,
        paddingBottom: 24,
    },
    button: {
        width: '90%',
        alignSelf: 'center',
        borderRadius: 10,
    },
});
