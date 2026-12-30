import React, { useEffect, useRef, useState } from "react";
import { Alert, TouchableOpacity, TextInput, View, Platform, PermissionsAndroid } from "react-native";
import Clipboard from "@react-native-clipboard/clipboard";
import SimpleToast from "react-native-simple-toast";
import { PERMISSIONS, request } from "react-native-permissions";
import QRCodeScanner from 'react-native-qrcode-scanner';
import { RNCamera } from 'react-native-camera';

import styles from "./styles";
import loc from "../../../loc";
import { ScreenLayout, Text } from "@Cypher/component-library";
import { CustomKeyboard, GradientInput, GradientInputNew } from "@Cypher/components";
import { colors, rtl } from "@Cypher/style-guide";
import { dispatchNavigate } from "@Cypher/helpers";
import { bitcoinRecommendedFee, getInvoiceByLightening, getMe } from "../../api/coinOSApis";
import useAuthStore from "@Cypher/stores/authStore";
import { isLightningRequest } from "@Cypher/helpers/addressDisplay";
import { emailRegex } from "@Cypher/helpers/regex";
import { btc, SATS } from "@Cypher/helpers/coinosHelper";
import { isBitcoinOnchainAddress, normalizeSendDestination } from "@Cypher/helpers/bitcoinAddress";
import { readInvoiceAmount } from "@Cypher/helpers/lightningInvoiceAmount";

export function startsWithLn(str: string) {
    return str.startsWith("ln");
}

const validateEmail = (email: string) => {
    return emailRegex.test(email);
}

const validateAddress = (address: string): { valid: boolean; type: string; warning: string } => {
    if (!address || address.length === 0) return { valid: true, type: '', warning: '' };
    
    const trimmed = address.trim();
    
    // Lightning invoice
    if (trimmed.toLowerCase().startsWith('lnbc') || trimmed.toLowerCase().startsWith('lntb') || trimmed.toLowerCase().startsWith('lnurl')) {
        return { valid: true, type: 'lightning', warning: '' };
    }
    
    // Bitcoin onchain (mainnet)
    if (trimmed.startsWith('bc1') || trimmed.startsWith('1') || trimmed.startsWith('3')) {
        return { valid: true, type: 'bitcoin', warning: '' };
    }
    
    // Liquid address
    if (trimmed.startsWith('lq1') || trimmed.startsWith('VJL') || trimmed.startsWith('ex1') || trimmed.startsWith('Gz')) {
        return { valid: true, type: 'liquid', warning: '' };
    }
    
    // CoinOS username (email-like)
    if (trimmed.includes('@')) {
        return { valid: true, type: 'username', warning: '' };
    }
    
    // Lightning invoice (generic ln prefix)
    if (trimmed.toLowerCase().startsWith('ln')) {
        return { valid: true, type: 'lightning', warning: '' };
    }
    
    // Unrecognized
    return { valid: false, type: 'unknown', warning: loc.cypherbox.payments.send.unrecognized_address };
}

export default function SendScreen({ navigation, route }: any) {
    const info = route.params;
    const [isSats, setIsSats] = useState(true);
    const [sats, setSats] = useState('');
    const [usd, setUSD] = useState('');
    const [sender, setSender] = useState(info?.to || info?.destination || '');
    const senderRef = useRef<TextInput>(null);
    // A withdrawal or a fiat-denominated send already knows where it is going.
    const showDestination = !info?.isWithdrawal && !info?.fiatAmount;
    // The hint is two lines: what to do, then the kinds of destination accepted. The first is the
    // field's placeholder, the second sits under the field while it is empty.
    const [hintTitle, hintKinds] = String(loc.cypherbox.payments.send.paste_destination_hint).split('\n').map(line => line.trim());

    console.log('SendScreen info:', JSON.stringify({ matchedRate: info?.matchedRate, currency: info?.currency, receiveType: info?.receiveType }));
    const [convertedRate, setConvertedRate] = useState(0.00);
    const [isLoading, setIsLoading] = useState(false);
    const [recommendedFee, setRecommendedFee] = useState<any>();
    const [selectedFee, setSelectedFee] = useState<number | null>(null);
    const [isScannerActive, setIsScannerActive] = useState(false);
    const [maxUSD, setMaxUSD] = useState(0);
    // Treat a Lightning invoice that arrives pre-filled via EITHER `to`
    // (scanner / deep-link) or `destination` (paste flow) as a paste, so the
    // amount-decode effect below runs and fills in the invoice amount.
    // Previously this only checked `destination`, so a scanned invoice that
    // landed in `to` left isPaste false and the amount stuck at 0. Lowercased
    // because QR-encoded BOLT11 is often uppercase. Withdrawals set their own
    // amount, so they opt out.
    const [isPaste, setIsPaste] = useState(
        !info?.isWithdrawal &&
        (info?.to || info?.destination || '').trim().toLowerCase().startsWith('ln'),
    )
    const [maxBalance, setMaxBalance] = useState<number>(0);

    useEffect(() => {
        const fetchBalance = async () => {
            try {
                const me = await getMe();
                if (me?.balance !== undefined) {
                    setMaxBalance(Number(me.balance));
                }
            } catch (e) {
                console.log('Could not fetch balance for max');
            }
        };
        if (info?.receiveType) fetchBalance(); // Only for CoinOS
    }, []);

    useEffect(() => {
        if (info?.isWithdrawal) {
            setSats(String(info?.value))
            setUSD(info?.converted)
        }
    }, [info?.isWithdrawal])

    useEffect(() => {
        if(info?.fiatAmount){
            let sats = Number(info?.fiatAmount / info?.matchedRate  * 100000000)
            setUSD(String(Number(info?.fiatAmount).toFixed(2)))
            setSats(String(sats))
        }
    }, [info])

    useEffect(() => {
        const lnSender = sender.trim().toLowerCase();
        if (!lnSender.startsWith('ln') && !sender.includes('@') && !recommendedFee) {
            const init = async () => {
                const res = await bitcoinRecommendedFee();
                setRecommendedFee(res);
                console.log('recommendedFee: ', res)
            }
            init();
        } else if (lnSender.startsWith('ln') && isPaste){
            // Two paths for a pasted Lightning invoice:
            //   1. Screen was opened with a pre-filled `info.destination`
            //      (e.g. deep-link / share-extension flow): the existing
            //      CoinOS-API decode runs and dispatches to ReviewPayment.
            //   2. User pasted manually via the paste button: decode
            //      locally with bolt11 so we work for Strike-only and
            //      Ark-only users (no CoinOS auth required). Populate
            //      the amount field so Strike's payment-quote API gets
            //      the right `amount.amount` instead of 0 — that's why
            //      pasting an Ark invoice into Strike Send was rejected.
            if (info?.destination) {
                setTimeout(() => handleLighteningInvoice(), 500);
            } else {
                const trimmed = sender.trim().toLowerCase();
                const invoice = readInvoiceAmount(trimmed);
                if (invoice.kind === 'amount') {
                    // Auto-jump to Review for non-zero amount invoices —
                    // Bam's UX request: "if its an invoice with [an
                    // amount], it should just take the user to the
                    // review screen [without] clicking next". The Next
                    // button is still wired up if the user hits it
                    // before the navigation lands.
                    setIsPaste(false); // prevent re-entry on focus return
                    reviewInvoiceAtItsAmount(trimmed, invoice.sats);
                }
                // Amount-less invoices: leave sats empty so the user
                // enters a value via the keyboard. The Strike API still
                // accepts that path because amount-less invoices require
                // an explicit amount in the payload.
                // An invoice that cannot be read: nothing happens here,
                // since this also runs while the invoice is still being
                // typed. Next refuses it and says why.
            }
        }
    }, [sender, isPaste, info?.destination])

    /**
     * Goes to the review with an invoice that names its own amount, at that amount.
     *
     * The invoice decides what is paid, not the amount field, so the review is always handed the
     * invoice's amount: on paste, and on Next when a different amount was typed after the paste.
     */
    const reviewInvoiceAtItsAmount = (invoiceText: string, invoiceSats: number) => {
        // Compute fiat now so we can both populate the field
        // (in case the user backs out of Review) and pass a
        // ready value into the Review screen below.
        const rate = Number(info?.matchedRate) || 0;
        // SendScreen's matchedRate convention is
        // currency-per-BTC (mirrors handleLighteningInvoice:
        //   `sats * matchedRate * btc(1)` → fiat). sats × btc(1)
        // = BTC, × rate = fiat.
        const fiatNum = rate > 0 ? invoiceSats * rate * btc(1) : 0;
        const fiatStr = fiatNum > 0 ? fiatNum.toFixed(2) : '';
        setSats(String(invoiceSats));
        setIsSats(true);
        if (fiatStr) setUSD(fiatStr);

        dispatchNavigate('ReviewPayment', {
            ...info,
            value: String(invoiceSats),
            converted: fiatStr,
            isSats: true,
            to: info?.isWithdrawal ? info?.to : invoiceText,
            fees: 0,
            type: 'lightening',
            matchedRate: info?.matchedRate,
            currency: info?.currency,
            recommendedFee: recommendedFee || 0,
            receiveType: info?.receiveType,
        });
    };

    async function requestCameraPermission() {
        if (Platform.OS === 'android') {
            const granted = await PermissionsAndroid.request(
                PermissionsAndroid.PERMISSIONS.CAMERA,
                {
                    title: loc.cypherbox.payments.send.camera_permission_title,
                    message: loc.cypherbox.payments.send.camera_permission_message,
                    buttonNeutral: loc.cypherbox.payments.send.ask_me_later,
                    buttonNegative: loc._.cancel,
                    buttonPositive: loc._.ok,
                },
            );
            if (granted === PermissionsAndroid.RESULTS.GRANTED) {
                console.log('You can use the camera');
            } else {
                console.log('Camera permission denied');
            }
        } else {
            const res = await request(PERMISSIONS.IOS.CAMERA);
            console.log('Camera permission:', res);
        }
    }

    const handlePaste = async () => {
        const clipboardContent = await Clipboard.getString();
        setSender(clipboardContent);
        setIsPaste(true)
        SimpleToast.show(loc.cypherbox.payments.send.pasted_from_clipboard, SimpleToast.SHORT);
    };

    // useEffect(() => {
    //     requestCameraPermission();
    // }, []);

    const handleLighteningInvoice = async () => {
        // An invoice this app cannot read is not passed on to be read elsewhere and reviewed at
        // someone else's reading of it. Nothing is said here, since this runs unasked: Next
        // refuses the invoice and says why.
        if (readInvoiceAmount(sender).kind === 'unreadable') return;
        setIsLoading(true);
        try {
            const response = await getInvoiceByLightening(sender);
            console.log('response getInvoiceByLightening: ', response)
            const dollarAmount = (response.amount_msat / 1000) * info?.matchedRate * btc(1);
            console.log('dollarAmount: ', dollarAmount)
            if(dollarAmount){
                dispatchNavigate('ReviewPayment', {
                    ...info,
                    value: response.amount_msat / 1000,
                    converted: dollarAmount,
                    // `value` is in sats here whichever unit the amount field is set to.
                    isSats: true,
                    to: info?.isWithdrawal ? info?.to : sender,
                    fees: 0,
                    type: 'lightening',
                    description: response?.description,
                    matchedRate: info?.matchedRate,
                    currency: info?.currency,
                    recommendedFee: recommendedFee || 0
                });    
            }
        } catch (error) {
            console.error('Error handleLighteningInvoice:', error);
            SimpleToast.show(loc.cypherbox.payments.send.lightning_invoice_failed, SimpleToast.SHORT);
        } finally {
            setIsLoading(false);
        }
    }

    const handleSendNext = async () => {
        setIsLoading(true);
        const amount = info?.receiveType ? isSats ? usd : sats : isSats ? sats : usd;
        
        // Validate address format before proceeding
        if (sender && !info?.isWithdrawal && !info?.fiatAmount) {
            const validation = validateAddress(sender);
            if (!validation.valid) {
                SimpleToast.show(loc.cypherbox.payments.send.unsupported_address, SimpleToast.LONG);
                setIsLoading(false);
                return;
            }
            // validateAddress goes by the first characters, which is right while someone is still
            // typing. At this point the address is final, so one that reads as Bitcoin has to decode
            // as Bitcoin. Stopping here keeps a mistyped address from being carried into the review
            // as a Liquid one. A username can begin with 1 or 3 as well, and has an @.
            if (validation.type === 'bitcoin' && !sender.includes('@') && !isBitcoinOnchainAddress(sender)) {
                SimpleToast.show(loc.cypherbox.payments.send.enter_valid_destination, SimpleToast.LONG);
                setIsLoading(false);
                return;
            }
        }
        if(info?.fiatAmount) {
            dispatchNavigate('ReviewPayment', {
                ...info,
                value: sats,
                converted: usd,
                isSats: isSats,
                to: info?.isWithdrawal ? info?.to : sender,
                fees: 0,
                type: info?.fiatType,
                matchedRate: info?.matchedRate,
                currency: info?.currency,
                recommendedFee,
                receiveType: info?.receiveType
            });
            setIsLoading(false);
        } else if (sender == '' && (!info?.to || info?.to == '')) {
            SimpleToast.show(loc.cypherbox.payments.common.enter_address_or_username, SimpleToast.SHORT);
            setIsLoading(false);
            return;
        } else if (startsWithLn(sender)) { //lightening invoice
            const invoiceText = sender.trim();
            const invoice = readInvoiceAmount(invoiceText);
            // Without a reading of the invoice there is no amount to put on the review, and asking
            // the user to type one would only put their guess there. Stop, and say what to do.
            if (invoice.kind === 'unreadable') {
                Alert.alert(
                    loc.cypherbox.payments.common.invoice_unreadable_title,
                    loc.cypherbox.payments.common.invoice_unreadable,
                    [{ text: loc._.ok }],
                );
                setIsLoading(false);
                return;
            }
            // The invoice names its own amount, and that amount is what gets paid: review that one,
            // whatever the amount field says. The field can differ when an amount is typed after
            // the paste, so say why the review shows another number.
            if (invoice.kind === 'amount') {
                const typedSats = Number(isSats ? sats : usd);
                if (typedSats > 0 && typedSats !== invoice.sats) {
                    SimpleToast.show(
                        String(loc.formatString(loc.cypherbox.payments.common.invoice_sets_amount, { sats: invoice.sats.toLocaleString() })),
                        SimpleToast.LONG,
                    );
                }
                reviewInvoiceAtItsAmount(invoiceText, invoice.sats);
                setIsLoading(false);
                return;
            }
            // No amount in the invoice: the typed amount is the amount, so there has to be one.
            if (!(Number(sats) > 0)) {
                SimpleToast.show(loc.cypherbox.payments.common.enter_amount, SimpleToast.SHORT);
                setIsLoading(false);
                return;
            }
            try {
                dispatchNavigate('ReviewPayment', {
                    ...info,
                    value: sats,
                    converted: usd,
                    isSats: isSats,
                    to: info?.isWithdrawal ? info?.to : invoiceText,
                    fees: 0,
                    type: 'lightening',
                    matchedRate: info?.matchedRate,
                    currency: info?.currency,
                    recommendedFee,
                    receiveType: info?.receiveType
                });

            } catch (error) {
                console.error('Error handleSendNext:', error);
                SimpleToast.show(loc.cypherbox.payments.common.send_lightning_failed, SimpleToast.SHORT);
            } finally {
                setIsLoading(false);
            }
        } else if (isBitcoinOnchainAddress(sender)) { //bitcoin onchain, any address format
            if (sats == '') {
                SimpleToast.show(loc.cypherbox.payments.common.enter_amount, SimpleToast.SHORT);
                setIsLoading(false);
                return;
            }

            const feeForBamskki = info?.receiveType ? (0.1 / 100) * Number(amount) : 0;
            const remainingAmount = Number(amount) - feeForBamskki;
            console.log('feeForBamskki: ', feeForBamskki)
            console.log('remainingAmount: ', remainingAmount)
            if (remainingAmount <= 0) {
                SimpleToast.show(loc.cypherbox.payments.common.not_enough_balance, SimpleToast.SHORT);
                setIsLoading(false);
                return;
            }

            try {
                if (info && info?.editAmount) {
                    info?.editAmount()
                }
                dispatchNavigate('ReviewPayment', {
                    ...info,
                    value: sats,
                    converted: usd,
                    isSats: isSats,
                    to: info?.isWithdrawal ? info?.to : normalizeSendDestination(sender),
                    fees: 0,
                    total: info?.total,
                    matchedRate: info?.matchedRate,
                    currency: info?.currency,
                    type: 'bitcoin',
                    feeForBamskki,
                    recommendedFee,
                    receiveType: info?.receiveType
                });
            } catch (error) {
                console.error('Error Send to bitcoin:', error);
                SimpleToast.show(loc.cypherbox.payments.common.send_bitcoin_failed, SimpleToast.SHORT);
            } finally {
                setIsLoading(false);
            }
        } else if (sender.includes("@")) { //username
            if (sats == '') {
                SimpleToast.show(loc.cypherbox.payments.common.enter_amount, SimpleToast.SHORT);
                setIsLoading(false);
                return;
            }
            try {
                dispatchNavigate('ReviewPayment', {
                    ...info,
                    value: sats,
                    converted: usd,
                    isSats: isSats,
                    to: info?.isWithdrawal ? info?.to : sender,
                    fees: 0,
                    type: 'username',
                    matchedRate: info?.matchedRate,
                    currency: info?.currency,
                    recommendedFee,
                    receiveType: info?.receiveType
                });
            } catch (error) {
                console.error('Error handleSendNext:', error);
                SimpleToast.show(loc.cypherbox.payments.common.send_lightning_failed, SimpleToast.SHORT);
            } finally {
                setIsLoading(false);
            }
        } else if (info?.receiveType) { //liquid address
            console.log('Sending to liquid address: ', info?.receiveType)
            if (sats == '') {
                SimpleToast.show(loc.cypherbox.payments.common.enter_amount, SimpleToast.SHORT);
                setIsLoading(false);
                return;
            }
            const feeForBamskki = (0.1 / 100) * Number(amount);
            const remainingAmount = Number(amount) - feeForBamskki;
            console.log('feeForBamskki: ', feeForBamskki)
            console.log('remainingAmount: ', remainingAmount)
            if (remainingAmount <= 0) {
                SimpleToast.show(loc.cypherbox.payments.common.not_enough_balance, SimpleToast.SHORT);
                setIsLoading(false);
                return;
            }

            try {
                dispatchNavigate('ReviewPayment', {
                    ...info,
                    value: sats,
                    converted: usd,
                    isSats: isSats,
                    to: info?.isWithdrawal ? info?.to : sender,
                    fees: 0,
                    matchedRate: info?.matchedRate,
                    currency: info?.currency,
                    type: 'liquid',
                    feeForBamskki,
                    recommendedFee,
                    receiveType: info?.receiveType
                });
            } catch (error) {
                console.error('Error Send to liquid:', error);
                SimpleToast.show(loc.cypherbox.payments.common.send_liquid_failed, SimpleToast.SHORT);
            } finally {
                setIsLoading(false);
            }
        } else {
            SimpleToast.show(loc.cypherbox.payments.send.enter_valid_destination, SimpleToast.SHORT);
            setIsLoading(false);
            return;
        }
    };

    const handleFeeSelect = (fee: number) => {
        setSelectedFee(fee);
    };

    const nextClickHandler = () => {
        dispatchNavigate('ReviewPayment', {
            value: sats,
            converted: usd,
            isSats: isSats,
            to: sender
        })
    }

    const handleScan = (e: any) => {
        setSender(e.data);
        setIsPaste(true);
        setIsScannerActive(false); // Close scanner after successful scan
    };

    useEffect(() => {
        if(info?.editAmount){

        }
    }, [info?.editAmount])

    const maxSendClickHandler = () => {
        info?.editAmount && info?.editAmount();
        const amount = info?.receiveType ? isSats ? usd : sats : isSats ? sats : usd;
        const feeForBamskki = info?.receiveType ? (0.1 / 100) * Number(amount) : 0;
        const remainingAmount = Number(amount) - feeForBamskki;
        console.log('feeForBamskki: ', feeForBamskki)
        console.log('remainingAmount: ', remainingAmount)
        if (remainingAmount <= 0) {
            SimpleToast.show(loc.cypherbox.payments.common.not_enough_balance, SimpleToast.SHORT);
            setIsLoading(false);
            return;
        }

        try {
            if (info && info?.editAmount) {
                info?.editAmount()
            }
            dispatchNavigate('ReviewPayment', {
                ...info,
                value: info?.total * SATS,
                converted: (info?.total * info?.matchedRate).toFixed(2), //convert in ysd
                isSats: true,
                to: info?.isWithdrawal ? info?.to : sender,
                fees: 0,
                isMaxUSDSelected: true,
                total: info?.total,
                matchedRate: info?.matchedRate,
                currency: info?.currency,
                type: 'bitcoin',
                feeForBamskki,
                recommendedFee,
                receiveType: info?.receiveType
            });
        } catch (error) {
            console.error('Error Send to bitcoin:', error);
            SimpleToast.show(loc.cypherbox.payments.common.send_bitcoin_failed, SimpleToast.SHORT);
        } finally {
            setIsLoading(false);
        }
    }

    console.log('senderrr: ', sender, isLoading || ((!startsWithLn(sender)) ? (sats?.length == 0 || sender?.length == 0) : (sender?.length == 0)))
    console.log('info: ', info)
    return (
        <>
            {isScannerActive ? (
                <ScreenLayout disableScroll showToolbar isBackButton onBackPress={() => setIsScannerActive(false)} title={loc.cypherbox.payments.send.scan_qr_title}>
                    <View style={styles.scannerContainer}>
                        <QRCodeScanner
                            onRead={handleScan}
                            flashMode={RNCamera.Constants.FlashMode.auto}
                        // topContent={<Text style={styles.centerText}>Scan the QR code</Text>}
                        // bottomContent={
                        //     <View style={styles.scannerFooter}>
                        //         <Button title="Cancel" onPress={() => setIsScannerActive(false)} />
                        //     </View>
                        // }
                        />
                    </View>
                </ScreenLayout>
            )
                :
                (
                    <ScreenLayout keyboardAware showToolbar isBackButton title={info?.isWithdrawal ? loc.cypherbox.payments.send.title_edit_amount : loc.cypherbox.payments.send.title_send_bitcoin}>
                        <View style={styles.container}>
                            <GradientInputNew 
                                isSats={isSats} 
                                sats={sats.length == 0 ? '0' : sats} 
                                setSats={setSats} 
                                usd={usd.length == 0 ? '0' : usd}
                                _colors={[colors.pink.extralight, colors.pink.default]}
                                showTitle={false}
                                currency={info?.currency}
                                // With a destination to enter, the amount keeps to its own height so the
                                // destination sits right under it instead of at the bottom of the screen.
                                containerStyle={showDestination ? styles.amountBox : undefined}
                            />

                            {info?.isWithdrawal && 
                                <>
                                    <TouchableOpacity onPress={maxSendClickHandler} style={[styles.btn]}>
                                        <Text bold style={{ fontSize: 13 }}>{loc.formatString(loc.cypherbox.payments.common.send_max_btc, { amount: info?.total })}</Text>
                                    </TouchableOpacity>
                                </>
                            }

                            {/* <GradientInput isSats={isSats} sats={sats} setSats={setSats} usd={usd} /> */}
                            {showDestination &&
                                <>
                                    {/* <Text h2 style={styles.destination}>Destination</Text> */}
                                    <View style={styles.priceView}>
                                        <Text bold style={styles.destLabel}>{loc.cypherbox.payments.send.destination}</Text>
                                        {/* Paste and Scan sit inside the field, the way the Bark send screen has them,
                                            in the Lightning account's pink where Bark's are white. */}
                                        <View style={[styles.destInputWrap, sender.length > 0 && styles.destInputWrapFilled]}>
                                            <TextInput
                                                ref={senderRef}
                                                // An address reads left to right in every language; the hint follows the app's language.
                                                style={[styles.destInput, sender.length > 0 && rtl.ltrText]}
                                                placeholder={hintTitle}
                                                placeholderTextColor={colors.gray.light}
                                                value={sender}
                                                onChangeText={newValue => {
                                                    setSender(newValue);
                                                    // A scanned/pasted Lightning invoice can land in the
                                                    // field directly (e.g. the keyboard's Scan Text)
                                                    // without going through the paste/scan buttons, which
                                                    // were the only places isPaste got set. Flag it so the
                                                    // amount-decode effect below runs and fills the amount.
                                                    if (newValue.trim().toLowerCase().startsWith('ln')) setIsPaste(true);
                                                }}
                                                autoCapitalize="none"
                                                autoCorrect={false}
                                                spellCheck={false}
                                                returnKeyType="done"
                                            />
                                            {sender.length > 0 && (
                                                <TouchableOpacity
                                                    onPress={() => setSender('')}
                                                    style={styles.clearBtn}
                                                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                                                    accessibilityRole="button">
                                                    <Text style={styles.clearBtnText}>✕</Text>
                                                </TouchableOpacity>
                                            )}
                                            <TouchableOpacity style={styles.pasteBtn} onPress={handlePaste}>
                                                <Text bold style={styles.fieldBtnText}>{loc.cypherbox.payments.send.paste}</Text>
                                            </TouchableOpacity>
                                            <TouchableOpacity style={styles.scanBtn} onPress={async () => { await requestCameraPermission(); setIsScannerActive(true); }}>
                                                <Text bold style={styles.fieldBtnText}>{loc.cypherbox.payments.common.scan}</Text>
                                            </TouchableOpacity>
                                        </View>
                                        {sender.length === 0 && !!hintKinds && (
                                            <Text style={styles.destHint}>{hintKinds}</Text>
                                        )}
                                        {/* The field is one line, so a long address runs past its edge: the whole
                                            address is shown under it. Not for a Lightning invoice or a name@domain. */}
                                        {sender.trim().length > 20 && !sender.includes('@') && !isLightningRequest(sender) && (
                                            <Text style={[styles.destFull, rtl.ltrText]}>
                                                {sender.trim()}
                                            </Text>
                                        )}
                                        {validateAddress(sender).warning !== '' && (
                                            <Text style={{ color: '#FFB020', fontSize: 12, marginTop: 6, marginHorizontal: 10, textAlign: 'center' }}>
                                                ⚠️ {validateAddress(sender).warning}
                                            </Text>
                                        )}
                                    </View>
                                </>
                            }
                        </View >
                        <CustomKeyboard
                            title={loc.cypherbox.payments.common.next}
                            prevSats={info?.value ? String(info?.value) : info?.fiatAmount ? String(info?.fiatAmount / info?.matchedRate  * 100000000) : false}
                            onPress={handleSendNext}
                            disabled={isLoading || ((!startsWithLn(sender)) ? (sats?.length == 0 || sender?.length == 0) : (sender?.length == 0))}
                            setSATS={setSats}
                            setUSD={setUSD}
                            setIsSATS={setIsSats}
                            matchedRate={info?.matchedRate}
                            currency={info?.currency}
                            maxBalance={maxBalance}
                        />
                    </ScreenLayout >
                )
            }
        </>
    );
}