import React, { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Input, Text } from "@Cypher/component-library";
import { ActivityIndicator, Animated, Dimensions, FlatList, Image, ImageBackground, Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TouchableOpacity, View } from "react-native";
import SimpleToast from "react-native-simple-toast";
import styles from "./styles";
import { GradientCard, GradientView } from "@Cypher/components";
import ListView from "./ListView";
// import BackgroundSvg from '../../assets/svg/transaction.svg';
// import Bitcoin from '../../assets/svg/bitcoin.svg';
import { colors, heights, widths } from "@Cypher/style-guide";
import debounce from "../../../blue_modules/debounce";
import { BlueStorageContext } from "../../../blue_modules/storage-context";
import screenHeight from "@Cypher/style-guide/screenHeight";
import { btc as btcHandle } from "@Cypher/helpers/coinosHelper";
import { dispatchNavigate } from "@Cypher/helpers";
import BottomModal from "../../../components/BottomModal";
import { useTheme } from "../../../components/themes";
import { OutputModalContent } from "../../../screen/send/coinControl";
import { createInvoice } from "@Cypher/api/coinOSApis";
import { AbstractWallet } from "../../../class";
import useAuthStore from "@Cypher/stores/authStore";
import { createInvoice as createInvoiceStrike } from "@Cypher/api/strikeAPIs";
import { getArkOnchainAddress } from "@Cypher/services/ark/receive";
import { isCoinosAllowed, isStrikeAllowed } from "@Cypher/services/featureFlags";
import MaskedView from "@react-native-masked-view/masked-view";
import loc from "../../../loc";

const whiteCapsule = require("@Cypher/assets/images/whitecapsule.png");
const orangeCapsule = require("@Cypher/assets/images/orangeCapsule.png");
const grassCapsule = require("@Cypher/assets/images/grasscapsule.png");
const blueCapsule = require("@Cypher/assets/images/bluecapsule.png");
const pinkCapsule = require("@Cypher/assets/images/pinkcapsule.png");
const redCapsule = require("@Cypher/assets/images/redcapsule.png");

const mask1 = require("@Cypher/assets/images/mask1.png");
const mask2 = require("@Cypher/assets/images/mask2.png");
const mask3 = require("@Cypher/assets/images/mask3.png");
const mask4 = require("@Cypher/assets/images/mask4.png");
const mask5 = require("@Cypher/assets/images/mask5.png");
const mask6 = require("@Cypher/assets/images/mask6.png");
const mask7 = require("@Cypher/assets/images/mask7.png");
const mask8 = require("@Cypher/assets/images/mask8.png");
const mask9 = require("@Cypher/assets/images/mask9.png");
const mask10 = require("@Cypher/assets/images/mask10.png");

function getCapsuleVisuals(satsAmount: number) {
    const ranges = [
        { barColor: blueCapsule, max: 1_100_000_000, min: 100_000_000 },
        { barColor: pinkCapsule, max: 110_000_000, min: 10_000_000 },
        { barColor: grassCapsule, max: 11_000_000, min: 1_000_000 },
        { barColor: orangeCapsule, max: 1_100_000, min: 100_000 },
        { barColor: whiteCapsule, max: 100_000, min: 0 },
    ];

    const barColor = satsAmount >= 1_100_000_000 ? redCapsule :
        satsAmount >= 110_000_000 ? blueCapsule :
        satsAmount >= 11_000_000 ? pinkCapsule :
        satsAmount >= 1_100_000 ? grassCapsule :
        satsAmount >= 100_000 ? orangeCapsule : whiteCapsule;

    const range = ranges.find(e => e.barColor === barColor);
    if (!range) return { barColor, maskElement: mask1 };

    const percentage = ((satsAmount - range.min) / (range.max - range.min));

    const maskElement = (1_100_000 <= satsAmount && satsAmount < 2_000_000) ||
        (11_000_000 <= satsAmount && satsAmount < 20_000_000) ||
        (110_000_000 <= satsAmount && satsAmount < 200_000_000) ? mask1 :
        percentage >= 0.9 ? mask10 :
        percentage >= 0.8 ? mask9 :
        percentage >= 0.7 ? mask8 :
        percentage >= 0.6 ? mask7 :
        percentage >= 0.5 ? mask6 :
        percentage >= 0.4 ? mask5 :
        percentage >= 0.3 ? mask4 :
        percentage >= 0.2 ? mask3 :
        percentage >= 0.1 ? mask2 : mask1;

    return { barColor, maskElement };
}

function ResultCapsulePreview({ satsAmount }: { satsAmount: number }) {
    if (satsAmount <= 0) return null;
    const { barColor, maskElement } = getCapsuleVisuals(satsAmount);
    return (
        <View style={{ width: 80, height: 18, borderRadius: 5, borderWidth: 1, borderColor: colors.white, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 2 }}>
            <MaskedView
                style={{ flex: 1, flexDirection: 'row', width: '100%', alignItems: 'center', justifyContent: 'center' }}
                maskElement={
                    <Image source={maskElement} resizeMode="contain" style={{ backgroundColor: 'transparent', width: '100%' }} />
                }
            >
                <Image source={barColor} resizeMode="contain" style={{ width: '99%', justifyContent: 'center', alignSelf: 'center' }} />
            </MaskedView>
        </View>
    );
}
// import { Bitcoin, Transaction, TransactionN } from "@Cypher/assets/svg";

export default function Capsules({ wallet, matchedRate, currency, to, vaultTab, toStrike, sale = null }: any) {
    const { colors: themeColors } = useTheme();
    const [ids, setIds] = useState([]);
    const [loading, setLoading] = useState(true);
    const [output, setOutput] = useState();
    const [bitcoinHash, setBitcoinHash] = useState();
    const [bitcoinStrikeHash, setBitcoinStrikeHash] = useState();
    const [bitcoinArkHash, setBitcoinArkHash] = useState<string | undefined>();
    console.log("🚀 ~ Capsules ~ ids:", ids)
    const [btc, setBtc] = useState('0.00');
    const [sendToAddress, setSendToAddress] = useState();
    const [selfAddress, setSelfAddress] = useState();
    const utxo = wallet.getUtxo(true).sort((a, b) => a.height - b.height || a.txid.localeCompare(b.txid) || a.vout - b.vout);
    const primaryColor = vaultTab ? colors.coldGreen : colors.green
    const [frozen, setFrozen] = useState(
        utxo.filter(out => wallet.getUTXOMetadata(out.txid, out.vout).frozen).map(({ txid, vout }) => `${txid}:${vout}`),
    );
    const { walletID, coldStorageWalletID, isAuth: isCoinosConnected, isStrikeAuth: isStrikeConnected, isArkAuth, strikeUser } = useAuthStore();
    // Region gates (services/featureFlags): a connected rail that is not
    // offered in this region is treated as unavailable on this surface.
    const isAuth = isCoinosConnected && isCoinosAllowed();
    const isStrikeAuth = isStrikeConnected && isStrikeAllowed();
    const { wallets, saveToDisk, sleep, isElectrumDisabled } = useContext(BlueStorageContext);

    const debouncedSaveFronen = useRef(
        debounce(async frzn => {
            utxo.forEach(({ txid, vout }) => {
                wallet.setUTXOMetadata(txid, vout, { frozen: frzn.includes(`${txid}:${vout}`) });
            });
            await saveToDisk();
        }, 500),
    );

    useEffect(() => {
        debouncedSaveFronen.current(frozen);
    }, [frozen]);

    useEffect(() => {
        (async () => {
            try {
                obtainWalletAddress();
                obtainSelfWalletAddress();
                await Promise.race([wallet.fetchUtxo(), sleep(10000)]);
            } catch (e) {
                console.log('coincontrol wallet.fetchUtxo() failed'); // either sleep expired or fetchUtxo threw an exception
            }
            const freshUtxo = wallet.getUtxo(true);
            setFrozen(freshUtxo.filter(out => wallet.getUTXOMetadata(out.txid, out.vout).frozen).map(({ txid, vout }) => `${txid}:${vout}`));
            setLoading(false);
        })();
    }, [wallet, setLoading, sleep]);
    // const offset = useRef(new Animated.Value(0)).current;
    // console.log("🚀 ~ Coins ~ offset:", offset);

    useEffect(() => {
        // Skip the CoinOS address pre-fetch entirely when the feature flag
        // hides the rail in this build — no point burning an API call to
        // populate a tile that won't render. Already-authed users still
        // hold their CoinOS balance; they just can't top it up from this
        // surface.
        if(isAuth && isCoinosAllowed()){
            (async () => {
                try {
                    const response = await createInvoice({
                        type: 'bitcoin',
                    });
                    setBitcoinHash(response.hash)
                    console.log('response: ', response)
                } catch (error) {
                    console.error('Error generating bitcoin address Capsules createInvoice:', error);
                }
            })();
        }
    }, [isAuth]);

    useEffect(() => {
        if(isStrikeAuth){
            (async () => {
                try {
                    const responseStrike = await createInvoiceStrike({
                        onchain: {
                        },
                        targetCurrency: "BTC" // Cypher Box: receive as Bitcoin, no auto-convert to fiat
                    });
                    console.warn('responseStrike: ', responseStrike)
                    setBitcoinStrikeHash(responseStrike.onchain?.address)
                } catch (error) {
                    console.error('Error generating bitcoin address Capsules createInvoiceStrike:', error);
                }
            })();
        }
    }, [isStrikeAuth])

    // Pre-generate the Ark on-chain "boarding" address as soon as the
    // capsules tab opens (mirrors the eager fetch we do for CoinOS and
    // Strike above). Funds sent to this address are picked up by the next
    // ASP round and become VTXOs in the Ark vault. Ark wallets that have
    // never received funds before need this — there's no point making the
    // user wait at the top-up review screen for it.
    useEffect(() => {
        if (isArkAuth) {
            (async () => {
                try {
                    const arkAddr = await getArkOnchainAddress();
                    setBitcoinArkHash(arkAddr);
                } catch (error) {
                    console.error('Error generating Ark on-chain address:', error);
                }
            })();
        }
    }, [isArkAuth]);

    const obtainWalletAddress = async () => {
        let newAddress;
        const allWallets = wallets.concat(false);
        const walletTemp = vaultTab ? allWallets.find((w: AbstractWallet) => w.getID() === walletID) : allWallets.find((w: AbstractWallet) => w.getID() === coldStorageWalletID);    
        try {
            if (!isElectrumDisabled) newAddress = await Promise.race([walletTemp.getAddressAsync(), sleep(1000)]);
        } catch (_) { }
        if (newAddress === undefined) {
            // either sleep expired or getAddressAsync threw an exception
            console.warn('either sleep expired or getAddressAsync threw an exception');
            newAddress = walletTemp._getExternalAddressByIndex(walletTemp.getNextFreeAddressIndex());
        } else {
            saveToDisk(); // caching whatever getAddressAsync() generated internally
        }
        console.log('newAddress: ', newAddress)
        setSendToAddress(newAddress);
    }

    const obtainSelfWalletAddress = async () => {
        let newAddress;
        const allWallets = wallets.concat(false);
        const walletTemp = vaultTab ? allWallets.find((w: AbstractWallet) => w.getID() === coldStorageWalletID) : allWallets.find((w: AbstractWallet) => w.getID() === walletID);    
        try {
            if (!isElectrumDisabled) newAddress = await Promise.race([walletTemp.getAddressAsync(), sleep(1000)]);
        } catch (_) { }
        if (newAddress === undefined) {
            // either sleep expired or getAddressAsync threw an exception
            console.warn('either sleep expired or getAddressAsync threw an exception');
            newAddress = walletTemp._getExternalAddressByIndex(walletTemp.getNextFreeAddressIndex());
        } else {
            saveToDisk(); // caching whatever getAddressAsync() generated internally
        }
        console.log('newAddress: ', newAddress)
        setSelfAddress(newAddress);
    }

    const moveToVaultClickHandler = async () => {
        let capsulesData: any = [];
        let capsuleTotal: any = 0;
        ids.forEach(id => {
            const found = utxo?.find(obj => `${obj.txid}:${obj.vout}` === id);
            if (found) capsulesData.push({
                id, value: found.value, address: found.address
            });
            if (found) capsuleTotal += found.value
        });
        if(vaultTab && !walletID){
            SimpleToast.show(loc.cypherbox.vault.storage_vault.capsules.need_hot_vault, SimpleToast.SHORT)
        } else if(!vaultTab && !coldStorageWalletID){
            SimpleToast.show(loc.cypherbox.vault.storage_vault.capsules.need_cold_vault, SimpleToast.SHORT)
        }
        else if (ids.length > 0) {
            dispatchNavigate('ColdStorage', {wallet, currency, utxo, ids, maxUSD: total, isMaxEdit: true, inUSD: inUSD, total: total, matchedRate, capsulesData, to: sendToAddress, vaultTab, vaultSend: true, title: !vaultTab ? "Transfer To Cold Vault" : undefined, capsuleTotal});
        } else {
            SimpleToast.show(loc.cypherbox.vault.storage_vault.capsules.select_to_send, SimpleToast.SHORT)
        }
    }

    console.log('selfAddress: ', selfAddress)

    const sendToBatchClickHandler = async () => {
        let capsulesData: any = [];
        let capsuleTotal: any = 0;
        ids.forEach(id => {
            const found = utxo?.find(obj => `${obj.txid}:${obj.vout}` === id);
            if (found) capsulesData.push({
                id, value: found.value, address: found.address
            });
            if (found) capsuleTotal += found.value
        });
        console.log('capsuleTotal: ', capsuleTotal)
        if (ids.length > 0) {
            dispatchNavigate('ColdStorage', {wallet, currency, capsuleTotal, utxo, ids, isMaxEdit: true, maxUSD: total, inUSD: inUSD, total: total, matchedRate, capsulesData, to: selfAddress, vaultTab, vaultSend: true, title: vaultTab ? "Batch Capsules" : undefined, isBatch: true});
        } else {
            SimpleToast.show(loc.cypherbox.vault.storage_vault.capsules.select_to_send, SimpleToast.SHORT)
        }
    }

    const addressClickHandler = async () => {
        // if(!isAuth){
        //     SimpleToast.show('You need to be logged in to Coinos.io to top up', SimpleToast.SHORT);
        //     return;
        // }
        if (!isAuth && !isStrikeAuth && !isArkAuth) {
            SimpleToast.show(loc.cypherbox.vault.storage_vault.capsules.login_to_top_up, SimpleToast.SHORT);
            return
        }
        let capsulesData: any = [];
        let capsuleTotal: any = 0;
        ids.forEach(id => {
            const found = utxo?.find(obj => `${obj.txid}:${obj.vout}` === id);
            if (found) capsulesData.push({
                id, value: found.value, address: found.address
            });
            if (found) capsuleTotal += found.value
        });
        if (ids.length > 0) {
            // toArk is the Ark on-chain "boarding" address — same role as
            // bitcoinHash (CoinOS) and bitcoinStrikeHash (Strike): the
            // construct-top-up screen renders one selectable card per
            // destination account that's both authed and has an address
            // available.
            dispatchNavigate('EditAmount', { isEdit: false, currency, capsuleTotal, vaultTab, wallet, utxo, ids, maxUSD: total, inUSD: inUSD.toFixed(2), total, matchedRate, capsulesData, to: bitcoinHash, toStrike: bitcoinStrikeHash, toArk: bitcoinArkHash, type: "TOPUP" });
            // dispatchNavigate('ColdStorage', {wallet, currency, capsuleTotal, utxo, ids, vaultTab, maxUSD: total, inUSD: inUSD, total: total, matchedRate, capsulesData, to: bitcoinHash, toStrike: bitcoinStrikeHash, type: "TOPUP"});
        } else {
            SimpleToast.show(loc.cypherbox.vault.storage_vault.capsules.select_to_send, SimpleToast.SHORT)
        }
    };
    
    // const addressClickHandler = () => { }

    const { total, totalSats, inUSD } = useMemo(() => {
        let totalSats = 0;
        ids.forEach(id => {
            const result = utxo?.find(obj => `${obj.txid}:${obj.vout}` === id)?.value;
            if (result) totalSats += result;
        });
        const BTCAmount = btcHandle(totalSats);
        // matchedRate is now USD-per-BTC, so BTC * rate = USD
        const inUSD = Number(BTCAmount) * Number(matchedRate);

        return { total: BTCAmount, totalSats, inUSD };
    }, [ids, utxo]);

    const onPressClickHandler = (id_: string) => {
        console.log("🚀 ~ onPressClickHandler ~ id:", id_)
        const isExist = ids.includes(id_);
        let newIds = [];
        if (isExist) {
            newIds = ids.filter(id => id != id_);
        } else {
            newIds = [...ids, id_];
        }
        setIds(newIds);
    }

    const handleSendBars = () => {
        if (ids.length > 0) {
            const usd = inUSD.toFixed(2);
            let capsulesData: any = [];
            utxo.forEach((u: any) => {
                const result = ids.includes(`${u.txid}:${u.vout}`);
                if (result) capsulesData.push({
                    id: `${u.txid}:${u.vout}`,
                    value: u.value || u.amount,
                    address: u.address,
                });
            });
            const capsuleTotal = capsulesData.reduce((acc: number, c: any) => acc + (c.value || 0), 0);
            // A swap sale skips the amount step: the quote fixed the amount to
            // the satoshi, and letting it be edited would send something the
            // quote does not cover. `exactSats` is what ColdStorage spends.
            if (sale) {
                if (capsuleTotal < sale.depositSats) {
                    SimpleToast.show(
                        `Select at least ${sale.depositSats.toLocaleString()} sats of capsules to cover this sale`,
                        SimpleToast.SHORT,
                    );
                    return;
                }
                dispatchNavigate('ColdStorage', {
                    wallet, currency, utxo, ids, capsulesData, capsuleTotal, vaultTab,
                    matchedRate: sale.usdPerBtc,
                    maxUSD: total, isMaxEdit: false,
                    inUSD: sale.settleUsd, total,
                    to: sale.depositAddress,
                    exactSats: sale.depositSats,
                    vaultSend: true,
                    title: 'Sell bitcoin for USDT Tron',
                });
                return;
            }
            dispatchNavigate('EditAmount', { isEdit: false, currency, vaultTab, wallet, utxo, ids, maxUSD: total, inUSD: inUSD.toFixed(2), total, matchedRate, to, toStrike, capsulesData, capsuleTotal });
        } else {
            SimpleToast.show(loc.cypherbox.vault.storage_vault.capsules.select_to_send, SimpleToast.SHORT)
        }
    };

    const handleChoose = item => setOutput(item);

    const handleUseCoin = u => {
        console.log('u: ', u[0])
        onPressClickHandler(`${u[0].txid}:${u[0].vout}`)
        setOutput(undefined);
        // onUTXOChoose(u);
    };

    const renderOutputModalContent = () => {
        const oFrozen = frozen.includes(`${output.txid}:${output.vout}`);
        const setOFrozen = value => {
            if (value) {
                setFrozen(f => [...f, `${output.txid}:${output.vout}`]);
            } else {
                setFrozen(f => f.filter(i => i !== `${output.txid}:${output.vout}`));
            }
        };
        return <OutputModalContent output={output} wallet={wallet} onUseCoin={handleUseCoin} frozen={oFrozen} setFrozen={setOFrozen} vaultTab={vaultTab} />;
    };

    return (
        <View style={styles.flex}>
            <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
                <Text bold style={[styles.desc, {flex: 1, marginHorizontal: undefined, marginRight: 10, marginLeft: 20}]}>{loc.cypherbox.vault.storage_vault.capsules.intro}</Text>
                <TouchableOpacity onPress={() => dispatchNavigate('CapsuleCatalog')} style={{marginLeft: 10, marginRight: 15, marginTop: 5, width: 28, height: 28, borderRadius: 14, borderWidth: 1.5, borderColor: vaultTab ? colors.coldGreen : colors.green, alignItems: 'center', justifyContent: 'center'}}>
                    <Text bold style={{color: vaultTab ? colors.coldGreen : colors.green, fontSize: 14}}>?</Text>
                </TouchableOpacity>
            </View>
            <View style={styles.titleStyle}>
                <Text bold style={styles.coin}>{loc.cypherbox.vault.storage_vault.capsules.column_capsules}</Text>
                <Text bold style={styles.size}>{loc.cypherbox.vault.storage_vault.capsules.column_size}</Text>
                <Text bold style={styles.label}>{loc.cypherbox.vault.storage_vault.capsules.column_label}</Text>
                <Text bold style={styles.select}>{loc.cypherbox.vault.storage_vault.capsules.column_select}</Text>
            </View>
            <View style={styles.border} />
            {loading ?
                <ActivityIndicator style={{ marginTop: 10, marginBottom: 20 }} color={colors.white} />
                :
                <FlatList
                    data={utxo}
                    keyExtractor={(_, index) => index.toString()}
                    showsVerticalScrollIndicator={false}
                    ListEmptyComponent={() => (
                        <View style={{ height: screenHeight / 3.5, justifyContent: 'center', alignItems: 'center', marginTop: 30 }}>
                            <Text white h3 bold>{loc.cypherbox.vault.storage_vault.capsules.empty}</Text>
                        </View>
                    )}
                    renderItem={({ item, index }) => <ListView wallet={wallet} item={item} onPress={onPressClickHandler} handleChoose={handleChoose} ids={ids} vaultTab={vaultTab} />}
                    style={{marginTop: 10}}
                />
            }
            {/* <ScrollView>
                {data.map((data_, index) => <ListView item={data_} onPress={onPressClickHandler} ids={ids} />)}
            </ScrollView> */}
            <View style={styles.bottomViewNew}>
                <Text h2 center>{loc.cypherbox.vault.storage_vault.capsules.selected_size}</Text>
                <View style={styles.priceView}>
                    <Input
                        onChange={setBtc}
                        value={`${total} BTC`}
                        keyboardType="number-pad"
                        editable={false}
                        textInputStyle={StyleSheet.flatten([styles.input, { borderColor: btc?.length > 0 ? primaryColor : colors.gray.default }])}
                    />
                    <Text h2 bold numberOfLines={1} style={{ marginStart: 10, width: 100, }}>~$ {inUSD.toFixed(2)}</Text>
                </View>
                <Text bold center style={styles.tips}>{loc.cypherbox.vault.storage_vault.capsules.tip_small}</Text>
                {vaultTab ?
                    <View style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                    }}>
                        <GradientView
                            onPress={handleSendBars}
                            style={styles.capsuleLinearGradientStyle}
                            linearGradientStyle={styles.capsuleMainShadowStyle}
                            topShadowStyle={[styles.capsuleOuterShadowStyle, vaultTab && { shadowColor: colors.coldGreen}]}
                            bottomShadowStyle={[styles.capsuleInnerShadowStyle, vaultTab && { shadowColor: colors.coldGreen}]}
                            linearGradientStyleMain={styles.capsuleLinearGradientStyleMain}
                        >
                            <Text h3 center>{loc.cypherbox.vault.storage_vault.capsules.send}</Text>
                        </GradientView>
                        <GradientView
                            onPress={addressClickHandler}
                            topShadowStyle={[styles.capsuleOuterShadowStyle, vaultTab && { shadowColor: colors.coldGreen}]}
                            bottomShadowStyle={[styles.capsuleInnerShadowStyle, vaultTab && { shadowColor: colors.coldGreen}]}
                            style={[styles.capsuleLinearGradientStyle, { marginStart: 25 }]}
                            linearGradientStyle={styles.capsuleMainShadowStyle}
                            linearGradientStyleMain={styles.capsuleLinearGradientStyleMain}
                        >
                            <Text h3 center>{loc.cypherbox.vault.storage_vault.capsules.top_up}</Text>
                        </GradientView>
                    </View>
                :
                    <View style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                    }}>
                        <GradientView
                            onPress={handleSendBars}
                            style={styles.capsuleLinearGradientStyle}
                            linearGradientStyle={styles.capsuleMainShadowStyle}
                            topShadowStyle={[styles.capsuleOuterShadowStyle, vaultTab && { shadowColor: colors.coldGreen}]}
                            bottomShadowStyle={[styles.capsuleInnerShadowStyle, vaultTab && { shadowColor: colors.coldGreen}]}
                            linearGradientStyleMain={styles.capsuleLinearGradientStyleMain}
                        >
                            <Text h3 center>{loc.cypherbox.vault.storage_vault.capsules.send}</Text>
                        </GradientView>
                        <GradientView
                            onPress={addressClickHandler}
                            topShadowStyle={[styles.capsuleOuterShadowStyle, vaultTab && { shadowColor: colors.coldGreen}]}
                            bottomShadowStyle={[styles.capsuleInnerShadowStyle, vaultTab && { shadowColor: colors.coldGreen}]}
                            style={[styles.capsuleLinearGradientStyle, { marginStart: 25 }]}
                            linearGradientStyle={styles.capsuleMainShadowStyle}
                            linearGradientStyleMain={styles.capsuleLinearGradientStyleMain}
                        >
                            <Text h3 center>{loc.cypherbox.vault.storage_vault.capsules.top_up}</Text>
                        </GradientView>
                    </View>
                }
                <View style={{
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginTop: 10,
                    marginRight: 35
                }}>
                    <GradientView
                        onPress={sendToBatchClickHandler}
                        style={styles.capsuleLinearGradientStyle}
                        linearGradientStyle={styles.capsuleMainShadowStyle}
                        topShadowStyle={[styles.capsuleOuterShadowStyle, vaultTab && { shadowColor: colors.coldGreen}]}
                        bottomShadowStyle={[styles.capsuleInnerShadowStyle, vaultTab && { shadowColor: colors.coldGreen}]}
                        linearGradientStyleMain={styles.capsuleLinearGradientStyleMain}
                    >
                        <Text h3 center>{loc.cypherbox.vault.storage_vault.capsules.consolidate}</Text>
                    </GradientView>
                    <GradientView
                        onPress={moveToVaultClickHandler}
                        topShadowStyle={[styles.capsuleOuterShadowStyle, vaultTab && { shadowColor: colors.coldGreen}]}
                        bottomShadowStyle={[styles.capsuleInnerShadowStyle, vaultTab && { shadowColor: colors.coldGreen}]}
                        style={[styles.capsuleLinearGradientStyle]}
                        linearGradientStyle={styles.capsuleMainShadowStyle}
                        linearGradientStyleMain={[styles.capsuleLinearGradientStyleMain]}
                    >
                        <Text h4 center>{vaultTab ? loc.cypherbox.vault.storage_vault.capsules.move_to_hot : loc.cypherbox.vault.storage_vault.capsules.move_to_cold}</Text>
                    </GradientView>
                </View>
            </View>
            <BottomModal
                isVisible={Boolean(output)}
                onClose={() => {
                    Keyboard.dismiss();
                    setOutput(undefined);
                }}
            >
                <KeyboardAvoidingView enabled={!Platform?.isPad} behavior={Platform.OS === 'ios' ? 'position' : null}>
                    <View style={[styles.modalContent, { backgroundColor: themeColors.elevated }]}>{output && renderOutputModalContent()}</View>
                </KeyboardAvoidingView>
            </BottomModal>

        </View>
    )
}