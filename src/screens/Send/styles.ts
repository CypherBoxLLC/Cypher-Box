import { colors, shadow, widths } from "@Cypher/style-guide";
import { ImageStyle, StyleSheet, TextStyle, ViewStyle } from "react-native";

interface Style {
    container: ViewStyle;
    priceView: ViewStyle;
    keyText: TextStyle;
    destination: TextStyle;
    centerText: TextStyle;
    scannerContainer: ViewStyle;
    scannerFooter: ViewStyle;
    btnHeight: ViewStyle;
    inputStyle: ImageStyle;
    btn: ViewStyle;
    destLabel: TextStyle;
    destInputWrap: ViewStyle;
    destInputWrapFilled: ViewStyle;
    destInput: TextStyle;
    destFull: TextStyle;
    destHint: TextStyle;
    amountBox: ViewStyle;
    clearBtn: ViewStyle;
    clearBtnText: TextStyle;
    pasteBtn: ViewStyle;
    scanBtn: ViewStyle;
    fieldBtnText: TextStyle;
}

export default StyleSheet.create<Style>({
    container: {
        flex: 1,
        top: -12
    },
    priceView: {
        justifyContent: 'center',
        marginHorizontal: 20,

        // marginTop: 5,
    },
    keyText: {
        fontSize: 24,
        lineHeight: 32,
        fontFamily: 'Lato-Medium',
    },
    centerText: {
        flex: 1,
        fontSize: 18,
        textAlign: 'center',
        color: '#000',
        marginTop: 20,
    },
    scannerContainer: {
        flex: 1,
        justifyContent: 'space-between',
    },
    scannerFooter: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        padding: 16,
    },
    destination: {
        width: '64%',
        alignSelf: 'center',
        marginTop: 16,
    },
    btnHeight: {
        height: 84
    },
    inputStyle: {
        width: '100%',
        height: 69,
    },
    btn: {
        // width: 148,
        paddingHorizontal: 12,
        height: 38,
        backgroundColor: colors.pink.default,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
        alignSelf: 'center',
    },
    // The destination field follows the Bark send screen: a dark field with small Paste and Scan
    // buttons inside it. Bark's are white; these take the Lightning account's pink.
    destLabel: {
        color: colors.white,
        fontSize: 13,
        marginTop: 16,
        marginBottom: 6,
        marginStart: 4,
    },
    destInputWrap: {
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: '#1a1a1a',
        borderRadius: 12,
        borderWidth: 1,
        borderColor: '#333',
        paddingHorizontal: 12,
        height: 64,
    },
    destInputWrapFilled: {
        borderColor: colors.pink.light,
    },
    destInput: {
        flex: 1,
        color: colors.white,
        fontSize: 14,
        paddingVertical: 10,
    },
    destHint: {
        color: colors.gray.light,
        fontSize: 12,
        marginTop: 8,
        textAlign: 'center',
    },
    amountBox: {
        flex: 0,
    },
    destFull: {
        color: colors.gray.light,
        fontSize: 13,
        lineHeight: 18,
        marginTop: 8,
        marginHorizontal: 4,
        textAlign: 'center',
    },
    clearBtn: {
        width: 22,
        height: 22,
        borderRadius: 11,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#333',
        marginStart: 6,
    },
    clearBtnText: {
        color: colors.gray.light,
        fontSize: 11,
        lineHeight: 14,
    },
    pasteBtn: {
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.pink.light,
        marginStart: 8,
    },
    scanBtn: {
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.pink.light,
        marginStart: 6,
    },
    fieldBtnText: {
        color: colors.pink.light,
        fontSize: 12,
        textTransform: 'uppercase',
    },

})
