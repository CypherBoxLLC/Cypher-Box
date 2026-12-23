import React, { useContext, useRef, useState } from "react";
import { Image, ScrollView, StyleSheet, TextInput, TouchableOpacity, View } from "react-native";
import SimpleToast from 'react-native-simple-toast';
import { Icon } from 'react-native-elements';

import styles from "./styles";
import { ScreenLayout, Text } from "@Cypher/component-library";
import { SavingVault, SwipeButton, VaultCapsules } from "@Cypher/components";
import { colors, ltr, rtl } from "@Cypher/style-guide";
import { dispatchNavigate, formatSats, formatUsd } from "@Cypher/helpers";
import { resetAndNavigate } from "@Cypher/helpers/navigation";
import { recordVaultSaleBroadcast } from "@Cypher/services/tron/vaultSale";
import { usdtSwapRunner, whenUsdtSwapStoreReady } from "@Cypher/stores/usdtSwapStore";
import { confirmLabels, vaultSendKind } from "@Cypher/helpers/vaultSendKind";
import { shortenAddress } from "../ColdStorage";
import PayjoinTransaction from "../../../class/payjoin-transaction";
import { PayjoinClient } from "payjoin-client";
import { BlueStorageContext } from "../../../blue_modules/storage-context";
import useAuthStore from "@Cypher/stores/authStore";
import Biometric from "../../../class/biometrics";
import loc, { formatBalanceWithoutSuffix } from "../../../loc";
import triggerHapticFeedback, { HapticFeedbackTypes } from '../../../blue_modules/hapticFeedback';
import Notifications from "../../../blue_modules/notifications";
import { BitcoinUnit } from "../../../models/bitcoinUnits";
import { btcToSatoshi } from "../../../blue_modules/currency";
const BlueElectrum = require('../../../blue_modules/BlueElectrum');
import { sendLightningPayment } from "@Cypher/api/coinOSApis";
import { sendStrikeLightningPayment } from "@Cypher/api/strikeAPIs";
import { recordEvent } from "@Cypher/stores/eventLogStore";
const bitcoin = require('bitcoinjs-lib');

// three rows of capsules, then "+N": a 79-capsule grid drew over the amounts
const MAX_GRID_CAPSULES = 15;

interface Props {
    route: any;
}

export default function ConfirmTransction({ route }: Props) {
    const { data } = route?.params;
    const { recipients = [], walletID, vaultTab, fee, memo, tx, satoshiPerByte, psbt, capsulesData = null, to = null, vaultSend, capsuleTotal, isBatch } = data;
    // by flow: a consolidation here is from and to Hot Vault addresses, a move goes
    // to the Cold Vault. `to` is the CoinOS deposit address even when the top-up
    // went to Strike or Bark.
    const labels = confirmLabels(vaultSendKind({ isBatch, vaultSend, vaultTab, to, toStrike: data?.toStrike, toArk: data?.toArk, autoSelected: data?.autoSelected, sale: data?.exactSats !== null && data?.exactSats !== undefined }), {
        vaultTab,
        toCoinos: !!to && data?.destinationAddress === to,
    });
    // the change the transaction really has (in sats, from the built transaction)
    const changeSats = typeof data?.changeSats === 'number' ? data.changeSats : (data?.capsuleTotal || 0) - (data?.sats || 0) - (data?.networkFees || 0);
    // a long selection is summarised instead of pushing the amounts off screen
    const capsuleCount = capsulesData ? capsulesData.length : (data?.coinsSelected || 0);
    const gridCapsules = capsulesData ? capsulesData.slice(0, MAX_GRID_CAPSULES) : [];
    const moreCapsules = capsulesData ? capsulesData.length - gridCapsules.length : 0;

    const [usd, setUSD] = useState('40');
    const [sats, setSats] = useState('100K sats  ~$' + usd);
    const [address, setAddress] = useState('bc1...34f');
    const [networkFees, setNetworkFees] = useState(5000);
    const [serviceFees, setServiceFees] = useState('~ 400 sats');
    const [totalFees, setTotalFees] = useState('~ 5400 sats (~0.2%)');
    const [note, setNote] = useState('');
    const [destinationAddress, setDestinationAddress] = useState('');
    const [visibleSelection, setVisibleSelection] = useState(false);
    const [selectedFees, setSelectedFees] = useState(1);
    // const [feeSats, setFeeSats] = useState(5000);
    const [feeUSD, setFeeUSD] = useState(1);
    const [feesEditable, setFeesEditable] = useState(false);
    const [satsEditable, setSatsEditable] = useState(false);
    const swipeButtonRef = useRef(null);
    const [isSendLoading, setIsSendLoading] = useState<boolean>(false);
    const { wallets, fetchAndSaveWalletTransactions } = useContext(BlueStorageContext);
    const [isLoading, setIsLoading] = useState(false);
    const [isPayjoinEnabled, setIsPayjoinEnabled] = useState(false);
    const [showFirePopup, setShowFirePopup] = useState(false);
    const wallet = wallets.find(w => w.getID() === walletID);
  
    const [isBiometricUseCapableAndEnabled, setIsBiometricUseCapableAndEnabled] = useState(false);
    
    // Lightning bridge params
    const { useLightningBridge, bridgeProvider, lightningInvoice } = route?.params || {};


    const setSats_ = (sats: any, usd: any) => {
        setUSD(usd);
        const value = Number(sats) / 10000;
        setSats(value + 'K sats ~$' + usd);
        setSatsEditable(true);
    }

    const handleToggle = (val: any) => {
        console.log("🚀 ~ handleToggle ~ value:", val)
        if (val) {
            // handleSendSats();
            send();
            // dispatchNavigate('TransactionBroadCastNew', {...data});
        }
    }

    const broadcast = async transaction => {
        await BlueElectrum.ping();
        await BlueElectrum.waitTillConnected();
    
        if (isBiometricUseCapableAndEnabled) {
          if (!(await Biometric.unlockWithBiometrics())) {
            return;
          }
        }
    
        const result = await wallet.broadcastTx(transaction);
        if (!result) {
          throw new Error(loc.errors.broadcast);
        }
    
        return result;
    };
    
    const getPaymentScript = () => {
        return bitcoin.address.toOutputScript(destinationAddress);
    };
    
    const send = async () => {
        setIsLoading(true);
        try {
            const txids2watch = [];
            if (!isPayjoinEnabled) {
                    await broadcast(tx);
            } else {
                const payJoinWallet = new PayjoinTransaction(psbt, txHex => broadcast(txHex), wallet);
                const paymentScript = getPaymentScript();
                const payjoinClient = new PayjoinClient({
                paymentScript,
                wallet: payJoinWallet,
                payjoinUrl: data?.payjoinUrl,
                });
                await payjoinClient.run();
                const payjoinPsbt = payJoinWallet.getPayjoinPsbt();
                if (payjoinPsbt) {
                const tx2watch = payjoinPsbt.extractTransaction();
                txids2watch.push(tx2watch.getId());
                }
            }
        
            const txid = bitcoin.Transaction.fromHex(tx).getId();
            txids2watch.push(txid);
            Notifications.majorTomToGroundControl([], [], txids2watch);
            let amount = 0;
            for (const recipient of recipients) {
              amount += recipient.value;
            }

            // Activity log: capture sats BEFORE the BTC-string reformat below.
            // recipients[].value is in satoshis (BlueWallet convention).
            // ConfirmTransction is the Hot Vault broadcast screen — Cold
            // Vault sends route through ConfirmHardwareTransaction instead.
            if (amount > 0) {
                recordEvent({ kind: 'onchain-sent', wallet: 'hot-vault', sats: amount });
            }

            amount = formatBalanceWithoutSuffix(amount, BitcoinUnit.BTC, false);
      
            // let amount = 0;
            // for (const recipient of recipients) {
            //     amount += recipient.value;
            // }
        
            // amount = formatBalanceWithoutSuffix(amount, BitcoinUnit.BTC, false);
            triggerHapticFeedback(HapticFeedbackTypes.NotificationSuccess);
            // A USDT sale: the transaction pays Flashnet's deposit address,
            // and the swap runner follows it from here, so the user lands on
            // the swap's progress rather than on Home with nothing to watch.
            await whenUsdtSwapStoreReady();
            const followed = recordVaultSaleBroadcast(usdtSwapRunner, {
                to,
                txID: txid,
                feeSats: typeof fee === 'number' ? Math.round(fee * 100000000) : null,
            });
            if (followed) {
                resetAndNavigate('HomeScreen', 'UsdtSwapProgress');
            } else {
                dispatchNavigate('TransactionBroadCastNew', {...data})
            }
            // navigate('Success', {
            //     fee: Number(fee),
            //     amount,
            // });
        
            setIsLoading(false);
        
            await new Promise(resolve => setTimeout(resolve, 3000)); // sleep to make sure network propagates
            fetchAndSaveWalletTransactions(walletID);
        } catch (error) {
            triggerHapticFeedback(HapticFeedbackTypes.NotificationError);
            setIsLoading(false);
            alert(error.message);
        }
    };

    console.log('data?.address: ', data)
    return (
        <ScreenLayout showToolbar disableScroll>
            <View style={styles.container}>
                <Text style={styles.title} center>{loc.cypherbox.payments.confirm_transaction.title}</Text>
                {/* <SavingVault
                    container={styles.savingVault}
                    innerContainer={styles.savingVault}
                    shadowTopBottom={styles.savingVault}
                    shadowBottomBottom={styles.savingVault}
                    bitcoinText={styles.bitcoinText}
                    imageStyle={styles.bitcoinImage}
                    titleStyle={styles.titleVault}
                    title="Hot Savings"
                    bitcoinValue='0.1 BTC ~ $6500'
                // onPress={savingVaultClickHandler}
                /> */}
                {/* scrolls, so nothing is drawn over the amounts or the slider */}
                <ScrollView style={styles.details} contentContainerStyle={styles.recipientView}>
                    {!isBatch &&
                        <Text bold style={styles.coinselected}>{loc.cypherbox.payments.confirm_transaction.capsules_selected + ' ' + capsuleCount}</Text>
                    }
                    {capsulesData && capsulesData.length > 0 ? (
                        <View style={styles.capsuleGrid}>
                            {gridCapsules.map((item: any, i: number) => (
                                <View key={item.id || i} style={styles.capsuleCell}>
                                    <VaultCapsules item={item.value} />
                                </View>
                            ))}
                            {moreCapsules > 0 &&
                                // ltr(): with no Latin letter in it, Android lays "+N" out right to left, as "N+"
                                <Text style={[styles.moreCapsules, rtl.ltrText]}>{ltr('+' + moreCapsules)}</Text>
                            }
                        </View>
                    ) : !isBatch && (
                        <View style={styles.capsuleGrid}>
                            {Array(Math.min(data?.coinsSelected || 0, MAX_GRID_CAPSULES)).fill(0).map((_, i) => (
                                <View key={i} style={styles.capsuleCell}>
                                    <VaultCapsules item={0} />
                                </View>
                            ))}
                        </View>
                    )}
                    <View style={styles.priceView}>
                        <View>
                            <Text style={styles.recipientTitle}>{labels.amount}</Text>
                            <Text bold style={[styles.value, vaultTab && {color: colors.coldGreen}, rtl.ltrText]}>{formatSats(Number(data?.sats) || 0) + ' ~' + formatUsd(data?.inUSD)}</Text>
                            <View style={styles.capsuleRow}>
                                <View style={styles.capsuleCell}>
                                    <VaultCapsules item={data?.sats || 0} />
                                </View>
                            </View>
                        </View>
                        {/* <TouchableOpacity style={styles.editAmount} onPress={editAmountClickHandler}>
                            <Text>Edit amount</Text>
                        </TouchableOpacity> */}
                    </View>
                    {/* a Consolidate edited to a smaller capsule has change too */}
                    {changeSats > 0 &&
                        <View style={[styles.priceView, {marginTop: 5}]}>
                            <View>
                                <Text style={styles.recipientTitle}>{loc.cypherbox.payments.confirm_transaction.change}</Text>
                                <Text bold style={[styles.value, vaultTab && {color: colors.coldGreen}, rtl.ltrText]}>{formatSats(changeSats) + (data?.matchedRate ? ' ~' + formatUsd(changeSats / 100000000 * Number(data.matchedRate)) : '')}</Text>
                                <View style={styles.capsuleRow}>
                                    <View style={styles.capsuleCell}>
                                        <VaultCapsules item={changeSats} />
                                    </View>
                                </View>
                            </View>
                        </View>
                    }
                    <View style={styles.priceView}>
                        <View>
                            <Text style={styles.recipientTitle}>{loc.cypherbox.payments.confirm_transaction.sent_from}</Text>
                            <Text style={styles.fees}>{labels.from}{shortenAddress(data.sentFrom)}</Text>
                        </View>
                    </View>
                    <View style={styles.priceView}>
                        <View>
                            <Text style={styles.recipientTitle}>{labels.toTitle}</Text>
                            <Text style={StyleSheet.flatten([styles.fees, { color: vaultTab ? colors.coldGreen : colors.green }])}>{labels.to}{shortenAddress(data?.destinationAddress)}</Text>
                        </View>
                    </View>
                    <View style={styles.priceView}>
                        <View>
                            <Text style={styles.recipientTitle}>{loc.cypherbox.payments.confirm_transaction.network_fee}</Text>
                            {/* the built transaction's fee in sats, also when a custom rate was picked */}
                            <Text style={StyleSheet.flatten([styles.fees, rtl.ltrText])}>~ {formatSats(Number(data?.networkFees) || 0)}{data?.networkFees && data?.matchedRate ? ` (~${formatUsd(data.networkFees / 100000000 * Number(data.matchedRate))})${data?.sats > 0 ? ` (${(data.networkFees / data.sats * 100).toFixed(1)}%)` : ''}` : ''}</Text>
                            {/* <Text style={StyleSheet.flatten(styles.fees)}>~ {btcToSatoshi(data?.fee)}</Text> */}
                        </View>
                    </View>
                    {/* <View style={styles.priceView}>
                        <View>
                            <Text style={styles.recipientTitle}>Service fee:</Text>
                            <Text style={styles.fees}>{serviceFees}</Text>
                        </View>
                    </View>
                    <View style={styles.priceView}>
                        <View>
                            <Text style={styles.recipientTitle}>Total fee:</Text>
                            <Text style={styles.fees}>{totalFees}</Text>
                        </View>
                    </View> */}
                    {data?.note &&
                        <Text h4>{loc.formatString(loc.cypherbox.payments.confirm_transaction.note, { note: data?.note })}</Text>                        
                    }
                </ScrollView>
                <View style={styles.swipeview}>
                    <SwipeButton ref={swipeButtonRef} onToggle={handleToggle} isLoading={isLoading} />
                </View>
                </View>
                
                {useLightningBridge && (
                    <TouchableOpacity 
                        onPress={() => setShowFirePopup(true)}
                        style={{ marginTop: 16, padding: 12, backgroundColor: '#333', borderRadius: 8, alignItems: 'center' }}
                    >
                        <Text style={{ color: '#FF65D4', fontSize: 14 }}>TEST: Trigger Fire Popup</Text>
                    </TouchableOpacity>
                )}
                
                {useLightningBridge && showFirePopup && (

                <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.9)', justifyContent: 'center', alignItems: 'center', zIndex: 9999 }}>
                    <View style={{ backgroundColor: '#0a0a0a', padding: 24, borderRadius: 20, borderWidth: 2, borderColor: '#FF65D4', width: '85%', alignItems: 'center' }}>
                        <Text style={{ fontSize: 18, color: '#FF65D4', fontWeight: 'bold', textAlign: 'center', marginBottom: 16 }}>{loc.cypherbox.payments.confirm_transaction.onchain_confirmed_fire}</Text>
                        
                        {/* Destination */}
                        <View style={{ marginBottom: 16, paddingHorizontal: 16 }}>
                            <Text style={{ fontSize: 12, color: '#888', textAlign: 'center', marginBottom: 4 }}>{loc.cypherbox.payments.common.to_colon}</Text>
                            <Text style={[{ fontSize: 13, color: '#ccc', textAlign: 'center', numberOfLines: 2 }, rtl.ltrText]}>{lightningInvoice}</Text>
                        </View>
                        
                        {/* Amount */}
                        <View style={{ marginVertical: 20 }}>
                            <View style={{ 
                                backgroundColor: '#FF65D4', 
                                paddingVertical: 12, 
                                paddingHorizontal: 32, 
                                borderRadius: 30,
                                borderWidth: 2,
                                borderColor: '#fff',
                                shadowColor: '#FF65D4',
                                shadowOffset: {width: 0, height: 0},
                                shadowOpacity: 0.8,
                                shadowRadius: 20,
                                elevation: 10
                            }}>
                                <Text style={[{ fontSize: 24, color: '#fff', fontWeight: 'bold' }, rtl.ltrText]}>{data?.sats || '0'} sats</Text>
                            </View>
                        </View>
                        
                        <Text style={{ fontSize: 14, color: '#888', textAlign: 'center', marginBottom: 20 }}>{loc.formatString(loc.cypherbox.payments.confirm_transaction.via_provider, { provider: bridgeProvider })}</Text>
                        
                        <TouchableOpacity 
                            onPress={async () => {
                                if (bridgeProvider === 'STRIKE') {
                                    try {
                                        SimpleToast.show(loc.cypherbox.payments.confirm_transaction.sending_via_strike, SimpleToast.SHORT);
                                        const result = await sendStrikeLightningPayment(lightningInvoice);
                                        console.log('Strike Lightning result:', result);
                                        setShowFirePopup(false);
                                        SimpleToast.show(loc.cypherbox.payments.confirm_transaction.sent_via_strike, SimpleToast.SHORT);
                                    } catch (err) {
                                        console.error('Strike payment error:', err);
                                        SimpleToast.show(String(loc.formatString(loc.cypherbox.payments.confirm_transaction.payment_failed, { error: err.message })), SimpleToast.LONG);
                                    }
                                } else if (bridgeProvider === 'COINOS') {
                                    try {
                                        SimpleToast.show(loc.cypherbox.payments.confirm_transaction.sending_via_coinos, SimpleToast.SHORT);
                                        const result = await sendLightningPayment(lightningInvoice, '', data?.sats);
                                        console.log('Coinos Lightning result:', result);
                                        setShowFirePopup(false);
                                        SimpleToast.show(loc.cypherbox.payments.confirm_transaction.sent_via_coinos, SimpleToast.SHORT);
                                    } catch (err) {
                                        console.error('Coinos payment error:', err);
                                        SimpleToast.show(String(loc.formatString(loc.cypherbox.payments.confirm_transaction.payment_failed, { error: err.message })), SimpleToast.LONG);
                                    }
                                }
                            }}
                            style={{ backgroundColor: '#FF65D4', paddingVertical: 14, paddingHorizontal: 40, borderRadius: 25 }}
                        >
                            <Text style={{ fontSize: 16, color: '#fff', fontWeight: 'bold' }}>{loc.cypherbox.payments.confirm_transaction.route_lightning}</Text>
                        </TouchableOpacity>
                        
                        <TouchableOpacity onPress={() => setShowFirePopup(false)} style={{ marginTop: 16 }}>
                            <Text style={{ fontSize: 14, color: '#666' }}>{loc._.cancel}</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            )}
        </ScreenLayout>
    )
}
