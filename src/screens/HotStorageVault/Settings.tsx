import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import styles from "./styles";
import { Dimensions, Image, ScrollView, StyleSheet, TouchableOpacity, View, Animated as RNAnimated, InteractionManager, ActivityIndicator, Alert, I18nManager } from "react-native";
import { Text } from "@Cypher/component-library";
import { colors, rtl } from "@Cypher/style-guide";
import { Back } from "@Cypher/assets/images";
import Animated, {
    useSharedValue,
    withTiming,
    Easing,
    useAnimatedStyle,
} from "react-native-reanimated";

import SimpleToast from "react-native-simple-toast";

import { PrivateKeyGenerater, Tips } from "@Cypher/components";
import { BlueStorageContext } from "../../../blue_modules/storage-context";
import useAuthStore from "@Cypher/stores/authStore";
import { AbstractHDElectrumWallet } from "../../../class/wallets/abstract-hd-electrum-wallet";
import { dispatchNavigate } from "@Cypher/helpers";
import Biometric from "../../../class/biometrics";
import {
    backupHotVaultSeedWithMeta,
    listHotVaultKeychainBackups,
    resetHotVaultBackupFully,
    resetHotVaultKeychainBackup,
    resetHotVaultMeta,
} from "@Cypher/services/hotVaultKeychain";
import SignerButton from "../SigningHome/SignerButton";
import { recordEvent } from "@Cypher/stores/eventLogStore";
import { hotVaultKeychainText } from "@Cypher/helpers/hotVaultKeychainText";
import triggerHapticFeedback, { HapticFeedbackTypes } from "../../../blue_modules/hapticFeedback";
import loc from "../../../loc";
import Notifications from "../../../blue_modules/notifications";
import showPrompt from "@Cypher/helpers/prompt";
import { dispatchReset } from "@Cypher/helpers/navigation";
import { useRoute } from "@react-navigation/native";
import { WatchOnlyWallet } from "../../../class";
import DeeplinkSchemaMatch from "../../../class/deeplink-schema-match";
import useImportTransaction from "./useImportTransaction";
import { startSigning } from "../SignOnce/start";
import { getBuildNumber, getVersion } from "react-native-device-info";
import { buildFlavorTag } from "@Cypher/services/buildFlavor";

// `header` is for a signing phone's home, where this is the whole screen: the signer goes above the rows, and the
// screen scrolls
export default function Settings({wallet, to, matchedRate, toStrike, header}: any) {
    // const [right] = useState(new Animated.Value(0));
    const firstView = useSharedValue(1);
    const secondView = useSharedValue(0);
    const thirdView = useSharedValue(0);
    const [right] = useState(new RNAnimated.Value(0));
    const [viewType, setViewType] = useState(0);
    const Container: any = header ? ScrollView : View;
    const scrollRef = useRef<any>(null);
    const { wallets, isAdvancedModeEnabled, saveToDisk, deleteWallet } = useContext(BlueStorageContext);
    const {
        setWalletID,
        setColdStorageWalletID,
        vaultTab,
        walletID,
        coldStorageWalletID,
        hotVaultKeychainBackups,
        setHotVaultKeychainBackup,
        signerWallets,
    } = useAuthStore();
    const multisigCount = Object.keys(signerWallets ?? {}).length;
    const [keychainBusy, setKeychainBusy] = useState(false);
    const thisWalletID = wallet?.getID?.();
    const isKeychainBackedUp = thisWalletID
        ? !!hotVaultKeychainBackups?.[thisWalletID]
        : false;
    // This vault's Keychain service handle. A new backup uses a random handle,
    // kept here in the store, so the walletID never reaches the ungated service
    // list; a legacy backup's handle is the walletID itself. Remove and the
    // signing-phone copy check go by this handle, not the walletID.
    const keychainRef = useMemo(() => {
        const stored = thisWalletID ? hotVaultKeychainBackups?.[thisWalletID] : undefined;
        return typeof stored === 'string' && stored ? stored : (thisWalletID ?? '');
    }, [hotVaultKeychainBackups, thisWalletID]);
    // iPhone Keychain or Android Keystore wording for the backup tile and a signing phone's row, in the current language
    const keychainText = hotVaultKeychainText().settings;
    // On a signing phone, whether the Keychain really holds a copy of this vault's seed, from listing the Keychain
    // (which doesn't open anything): the hint above can be out of date, and a copy nobody can see is the one thing a
    // signing phone mustn't keep.
    const [keychainCopy, setKeychainCopy] = useState(false);
    useEffect(() => {
        if (!header || !keychainRef) return;
        listHotVaultKeychainBackups()
            .then(ids => setKeychainCopy(ids.includes(keychainRef)))
            .catch(() => {});
    }, [header, keychainRef, isKeychainBackedUp]);
    // const wallet = vaultTab ? useRef(wallets.find(w => w.getID() === coldStorageWalletID)).current : useRef(wallets.find(w => w.getID() === walletID)).current;
    // on a signing phone this tab sits on the home screen, which can have no params
    const { name, params: routeParams = {} } = useRoute();
    const { isEditable } = routeParams;
    const [transactionMemo, setTransactionMemo] = useState('');
    const { importFromFile: importTransaction, importFromQr: importQrTransaction } = useImportTransaction(wallet, transactionMemo);

    const [hideTransactionsInWalletsList, setHideTransactionsInWalletsList] = useState(!wallet.getHideTransactionsInWalletsList());
    const [isAdvancedModeEnabledRender, setIsAdvancedModeEnabledRender] = useState(false);
    const [isBIP47Enabled, setIsBIP47Enabled] = useState(wallet.isBIP47Enabled());
    const [masterFingerprint, setMasterFingerprint] = useState();
    const [isLoading, setIsLoading] = useState(false);
    const derivationPath = useMemo(() => {
        try {
            const path = wallet.getDerivationPath();
            return path.length > 0 ? path : null;
        } catch (e) {
            return null;
        }
    }, [wallet]);

    useLayoutEffect(() => {
        isAdvancedModeEnabled().then(setIsAdvancedModeEnabledRender);

        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hideTransactionsInWalletsList, isBIP47Enabled]);

    useEffect(() => {
        // decode route params
        if (routeParams.uri) {
            try {
                const { address, amount, memo, payjoinUrl: pjUrl } = DeeplinkSchemaMatch.decodeBitcoinUri(routeParams.uri);
                if (memo?.trim().length > 0) {
                    setTransactionMemo(memo);
                }
            } catch (error) {
                console.log(error);
                Alert.alert(loc.errors.error, loc.send.details_error_decode);
            }
        }
    }, [routeParams]);


    useEffect(() => {
        if (isAdvancedModeEnabledRender && wallet.allowMasterFingerprint()) {
            InteractionManager.runAfterInteractions(() => {
                setMasterFingerprint(wallet.getMasterFingerprintHex());
            });
        }
    }, [isAdvancedModeEnabledRender, wallet]);


    const nextClickInitiate = () => {
        backClickHandler();
    }

    const infoViewClickHandler = () => {
        firstView.value = withTiming(0, {
            duration: 1000,
            easing: Easing.linear,
        });

        secondView.value = withTiming(1, {
            duration: 1000,
            easing: Easing.linear,
        });
    }

    const backupSeedPhraseClickHandler = () => {
        setViewType(1);
        // the second panel starts at the top, which may be scrolled out of sight on a signing phone's home
        scrollRef.current?.scrollTo?.({ y: 0, animated: true });
        RNAnimated.timing(right, {
            toValue: Dimensions.get('window').width * 1.15,
            duration: 250,
            useNativeDriver: false,
        }).start();
        // firstView.value = withTiming(0, {
        //     duration: 1000,
        //     easing: Easing.linear,
        // });

        // thirdView.value = withTiming(1, {
        //     duration: 1000,
        //     easing: Easing.linear,
        // });
    }

    /**
     * Retroactive "save seed to Keychain" for an existing hot vault.
     *
     * Distinct from the creation-time opt-in on SavingVault: this path is for
     * users who either declined the Switch at creation, or existed before
     * Keychain backup shipped. Reads the mnemonic directly from the in-memory
     * wallet object (already decrypted by BlueApp on launch), so no extra
     * biometric prompt — the write itself is silent with our access-control
     * settings; only the future READ will prompt FaceID/passcode.
     */
    const handleKeychainBackup = async () => {
        if (keychainBusy) return;
        const mnemonic = wallet?.getSecret?.();
        if (!thisWalletID || !mnemonic) {
            SimpleToast.show(loc.cypherbox.vault.storage_vault.settings.seed_read_failed, SimpleToast.SHORT);
            return;
        }
        setKeychainBusy(true);
        // Retroactive backup from vault Settings — stamp `createdAt` with
        // "now" so the row in the Recover picker reflects when the user
        // actually chose to back this vault up, not when the wallet
        // itself was generated. Same helper as the create flow so both
        // paths end up with a matching meta sidecar.
        const result = await backupHotVaultSeedWithMeta(
            thisWalletID,
            mnemonic,
            { createdAt: Date.now() },
        );
        setKeychainBusy(false);
        if (result.ok) {
            setHotVaultKeychainBackup(thisWalletID, true, result.ref);
            triggerHapticFeedback(HapticFeedbackTypes.NotificationSuccess);
            SimpleToast.show(keychainText.savedToast, SimpleToast.SHORT);
        } else if (result.kind === "no-biometric-gate") {
            // Android gave back a cipher not bound to a fingerprint; the helper
            // removed the un-gated entry instead of storing an unprotected
            // seed. Do not set the backup flag.
            console.warn(
                "[HotVault] Keychain save rejected, no biometric gate (storage=",
                result.storage,
                ")",
            );
            SimpleToast.show(
                loc.cypherbox.vault.storage_vault.settings.keychain_no_fingerprint,
                SimpleToast.LONG,
            );
        } else {
            console.warn("[HotVault] Keychain save failed:", result.error);
            SimpleToast.show(keychainText.saveFailedToast, SimpleToast.LONG);
        }
    };

    const handleKeychainRemove = () => {
        if (keychainBusy || !thisWalletID) return;
        Alert.alert(
            keychainText.removeTitle,
            header ? loc.cypherbox.seed_signer.vault.remove_copy_body : keychainText.removeBody,
            [
                { text: loc._.cancel, style: "cancel" },
                {
                    text: loc.cypherbox.vault.storage_vault.settings.remove,
                    style: "destructive",
                    onPress: async () => {
                        // Target the backup's handle (random for a new backup,
                        // the walletID for a legacy one) captured before the
                        // store hint is cleared below.
                        const ref = keychainRef;
                        setKeychainBusy(true);
                        // Full wipe — seed + meta sidecar. Leaving a meta
                        // orphan would make the Recover screen render a
                        // legacy-looking row for a vault the user just
                        // asked to remove; `resetHotVaultBackupFully`
                        // tears down both atomically (from caller POV).
                        const ok = await resetHotVaultBackupFully(
                            ref,
                        );
                        setKeychainBusy(false);
                        // Clear the zustand hint either way — if the Keychain
                        // call failed, the entry may or may not still exist,
                        // but the user asked to forget about it and we'd
                        // rather be optimistic than leave a stale "✓".
                        setHotVaultKeychainBackup(thisWalletID, false);
                        // the signing phone's row goes by what the Keychain holds, so look again
                        if (header) {
                            listHotVaultKeychainBackups()
                                .then(ids => setKeychainCopy(ids.includes(ref)))
                                .catch(() => {});
                        }
                        if (ok) {
                            triggerHapticFeedback(
                                HapticFeedbackTypes.NotificationSuccess,
                            );
                        }
                    },
                },
            ],
        );
    };

    const backClickHandler = () => {
        // secondView.value = withTiming(0, {
        //     duration: 1000,
        //     easing: Easing.linear,
        // });

        // thirdView.value = withTiming(0, {
        //     duration: 1000,
        //     easing: Easing.linear,
        // });

        // firstView.value = withTiming(1, {
        //     duration: 1000,
        //     easing: Easing.linear,
        // });
    }

    const animatedStyle = useAnimatedStyle(() => {
        return {
            opacity: firstView.value, // Use the value directly
            zIndex: firstView.value === 0 ? 0 : 1,
        };
    });

    const animatedStyle2 = useAnimatedStyle(() => {
        return {
            opacity: secondView.value, // Use the value directly 
            zIndex: secondView.value === 0 ? 0 : 1,
        };
    });

    const animatedStyle3 = useAnimatedStyle(() => {
        return {
            opacity: thirdView.value, // Use the value directly 
            zIndex: thirdView.value === 0 ? 0 : 1,
        };
    });

    const leftToRight = () => {
        RNAnimated.timing(right, {
            toValue: 0,
            duration: 250,
            useNativeDriver: false,
        }).start();
    };

    const rightToLeft = async () => {
        setViewType(0);
        scrollRef.current?.scrollTo?.({ y: 0, animated: true });
        RNAnimated.timing(right, {
            toValue: Dimensions.get('window').width * 1.32,
            duration: 250,
            useNativeDriver: false,
        }).start();
    };

    // Picks which address the Vault tab shows. Serves the cold vault too: this
    // screen is shared, and the selection is keyed by walletID.
    const navigateToAddresses = () =>
        dispatchNavigate('WalletAddresses', {
            walletID: wallet.getID(),
            isTouchable: true,
            selectForVaultDisplay: true,
        });

    const navigateToXPub = () =>
        dispatchNavigate('WalletXpubRoot', {
            screen: 'WalletXpub',
            params: {
                walletID: wallet.getID(),
            },
        });

    const navigateToOverviewAndDeleteWallet = () => {
        setIsLoading(true);
        let externalAddresses = [];
        try {
            externalAddresses = wallet.getAllExternalAddresses();
        } catch (_) { }
        Notifications.unsubscribe(externalAddresses, [], []);

        // DO NOT wipe the Keychain backup on wallet delete. The whole point
        // of the Keychain backup is to survive wallet deletion and app
        // reinstall so the user can recover via the "Recover from Keychain"
        // flow. Tearing it down here would make that flow useless in the
        // most common recovery scenario (user deletes a vault they meant to
        // keep, or wipes app data). The Recover screen's enumeration is the
        // canonical UI path to surface any retained backups. Explicit
        // "remove backup" still exists in vault Settings for users who want
        // to purge the Keychain entry while keeping the wallet.

        deleteWallet(wallet);
        vaultTab ? setColdStorageWalletID(undefined) : setWalletID(undefined);
        // Activity log: only emit for cold-vault deletions; hot-vault
        // deletions are intentionally not logged (Bam's call — symmetry
        // isn't a strong enough reason to ship an unrequested event kind).
        if (vaultTab) {
            recordEvent({ kind: 'cold-vault-deleted' });
        }
        dispatchReset('HomeScreen');
        saveToDisk(true);
        triggerHapticFeedback(HapticFeedbackTypes.NotificationSuccess);
    };

    const presentWalletHasBalanceAlert = useCallback(async () => {
        triggerHapticFeedback(HapticFeedbackTypes.NotificationWarning);
        try {
            const walletBalanceConfirmation = await showPrompt(
                loc.cypherbox.vault.storage_vault.settings.delete_vault,
                loc.formatString(loc.cypherbox.vault.storage_vault.settings.delete_balance_prompt, { balance: wallet.getBalance() }),
                true,
                'plain-text',
                true,
                loc.cypherbox.vault.storage_vault.settings.delete
            );
            if (Number(walletBalanceConfirmation) === wallet.getBalance()) {
                navigateToOverviewAndDeleteWallet();
            } else {
                triggerHapticFeedback(HapticFeedbackTypes.NotificationError);
                setIsLoading(false)
                // alert("The provided balance amount does not match this wallet’s balance. Please try again.");
            }
        } catch (_) { }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleDeleteButtonTapped = () => {
        triggerHapticFeedback(HapticFeedbackTypes.NotificationWarning);
        Alert.alert(
            loc.cypherbox.vault.storage_vault.settings.delete_vault,
            loc.cypherbox.vault.storage_vault.settings.are_you_sure,
            [
                {
                    text: loc.cypherbox.vault.storage_vault.settings.yes_delete,
                    onPress: async () => {
                        const isBiometricsEnabled = await Biometric.isBiometricUseCapableAndEnabled();
                        if (isBiometricsEnabled) {
                            if (!(await Biometric.unlockWithBiometrics())) {
                                return;
                            }
                        }
                        if (wallet.getBalance() > 0 && wallet.allowSend()) {
                            presentWalletHasBalanceAlert();
                        } else {
                            navigateToOverviewAndDeleteWallet();
                        }
                    },
                    style: 'destructive',
                },
                { text: loc.cypherbox.vault.storage_vault.settings.no_cancel, onPress: () => { }, style: 'cancel' },
            ],
            { cancelable: false },
        );
    };

    // Signs for a watch-only wallet (a Cold Vault on another phone, Sparrow...): the sign-once screen scans the
    // transaction and shows what it does before anything is signed
    const handlePsbtSign = () => startSigning({ mode: 'vault' });

    // A signing phone's Delete is a wipe: the seed leaves the phone, Keychain backup included, which an ordinary
    // delete keeps for recovery. The app's copy only goes once the Keychain one is confirmed gone, so a failure never
    // leaves the user thinking the seed is off the phone when it isn't.
    const wipeSeed = async () => {
        if (await Biometric.isBiometricUseCapableAndEnabled()) {
            if (!(await Biometric.unlockWithBiometrics())) return;
        }
        // Target the backup's handle (random for a new backup, the walletID for a legacy one).
        const ref = keychainRef;
        const keychainCleared =
            (await resetHotVaultKeychainBackup(ref)) &&
            !(await listHotVaultKeychainBackups()).includes(ref);
        if (!keychainCleared) {
            Alert.alert(
                loc.cypherbox.seed_signer.vault.wipe_failed_title,
                loc.cypherbox.seed_signer.vault.wipe_failed_body,
            );
            return;
        }
        // the backup's date and label, nothing secret
        await resetHotVaultMeta(ref);
        setHotVaultKeychainBackup(thisWalletID, false);
        navigateToOverviewAndDeleteWallet();
        SimpleToast.show(loc.cypherbox.seed_signer.vault.wiped, SimpleToast.LONG);
    };

    const handleWipeTapped = () => {
        triggerHapticFeedback(HapticFeedbackTypes.NotificationWarning);
        Alert.alert(
            loc.cypherbox.seed_signer.vault.wipe_title,
            loc.cypherbox.seed_signer.vault.wipe_body,
            [
                { text: loc._.cancel, style: 'cancel' },
                { text: loc.cypherbox.seed_signer.vault.wipe_confirm, style: 'destructive', onPress: wipeSeed },
            ],
        );
    };

    // A signing phone's home has these under the signer, as one list of buttons, in the order they're needed: the
    // public key goes to the watch-only wallet first, then the seed is backed up and the addresses checked against
    // that wallet's, then help and other ways to sign, and last the wipe. There's no way out of the mode: it's one-way
    // (services/seedSignerLock). The same actions as the rows of an everyday Hot Vault, without signing (it's above).
    const signerButtons: { label: string; onPress: () => void; disabled?: boolean; danger?: boolean }[] = [
        { label: loc.cypherbox.seed_signer.vault.public_key, onPress: navigateToXPub },
        {
            label: loc.cypherbox.seed_signer.vault.seedqr_backup,
            onPress: () => dispatchNavigate('SeedQRBackup', { walletID: wallet.getID() }),
        },
        { label: loc.cypherbox.vault.storage_vault.settings.show_addresses, onPress: navigateToAddresses },
        { label: loc.cypherbox.vault.storage_vault.settings.backup_seed, onPress: backupSeedPhraseClickHandler },
        // No backing up to the Keychain here: a signing phone keeps no second copy of the seed, one that outlives
        // deleting the vault or the app. A copy made before, in normal mode or by an earlier version, can be removed.
        ...(keychainCopy || isKeychainBackedUp
            ? [{
                label: keychainBusy ? keychainText.signerRemoving : keychainText.signerRemove,
                onPress: handleKeychainRemove,
                disabled: keychainBusy,
            }]
            : []),
        { label: loc.cypherbox.seed_signer.signing_safely, onPress: () => dispatchNavigate('SigningSafetyGuide') },
        { label: loc.cypherbox.seed_signer.vault.sign_from_backup, onPress: () => startSigning() },
        // one key of a multisig made in Nunchuk, Sparrow or BlueWallet, signed from its SeedQR: the wallets it signs for
        {
            label: multisigCount
                ? String(loc.formatString(loc.cypherbox.seed_signer.multisig_wallets_count, { count: multisigCount }))
                : loc.cypherbox.seed_signer.multisig_wallets,
            onPress: () => dispatchNavigate('SignerWallets'),
        },
        { label: loc.cypherbox.seed_signer.check_address, onPress: () => dispatchNavigate('CheckSignerAddress') },
        { label: loc.cypherbox.vault.storage_vault.settings.info, onPress: rightToLeft },
        { label: loc.cypherbox.seed_signer.app_settings, onPress: () => dispatchNavigate('Settings') },
        { label: loc.cypherbox.seed_signer.vault.wipe, onPress: handleWipeTapped, danger: true },
    ];

    return (
        <Container ref={scrollRef} style={{
            flex: 1,
        }}>
            {isLoading ?
                <View style={{flex: 1, justifyContent: 'center', alignItems: 'center'}}>
                    <ActivityIndicator color={'white'} />
                </View>
            :
                // Animation target: slide the row container left to
                // expose the second panel (settingView2). Originally
                // used `style={{ right: <Animated.Value> }}`, which
                // iOS honored as a layout offset on a non-positioned
                // View but Android (and especially Fabric under RN
                // 0.76 New Arch) silently ignored — the seed-reveal
                // button appeared to do nothing. translateX is the
                // portable equivalent: `right` increasing by N is the
                // same as `translateX` of -N.
                <RNAnimated.View
                    style={[
                        styles.main,
                        // right-to-left swaps the second panel's `right` offset to the left side, so there it slides
                        // in the other way; sliding left as well left Info and the seed backup blank
                        { transform: [{ translateX: I18nManager.isRTL ? right : RNAnimated.multiply(right, -1) }] },
                    ]}
                >
                    {header ? (
                        <View style={styles.signerRows}>
                            {header}
                            {signerButtons.map(button => (
                                <SignerButton key={button.label} {...button} />
                            ))}
                        </View>
                    ) : (
                        <View style={styles.settingView}>
                            {/* <View style={styles.rowview}>
                                <Text bold style={styles.text}>Name Your Vault</Text>
                                <View style={styles.blankspace} />
                            </View> */}
                            {/* <View style={styles.line} /> */}
                            {!vaultTab &&
                                <>
                                    <TouchableOpacity onPress={backupSeedPhraseClickHandler}>
                                        <Text bold style={styles.text}>{loc.cypherbox.vault.storage_vault.settings.backup_seed}</Text>
                                    </TouchableOpacity>
                                    <View style={styles.line} />
                                    {/*
                                      Keychain backup tile. Hidden on cold vault
                                      (!vaultTab) because cold vaults are typed-in
                                      watch-only xpubs with no on-device secret to
                                      back up — the seed lives on the signing device.
                                    */}
                                    <TouchableOpacity
                                        onPress={
                                            isKeychainBackedUp
                                                ? handleKeychainRemove
                                                : handleKeychainBackup
                                        }
                                        disabled={keychainBusy}
                                    >
                                        <Text bold style={styles.text}>
                                            {keychainBusy
                                                ? keychainText.updating
                                                : isKeychainBackedUp
                                                ? keychainText.savedRemove
                                                : keychainText.backUp}
                                        </Text>
                                    </TouchableOpacity>
                                    <View style={styles.line} />
                                </>
                            }
                            {wallet instanceof AbstractHDElectrumWallet && (
                                <>
                                    <TouchableOpacity onPress={navigateToAddresses}>
                                        <Text bold style={styles.text}>{loc.cypherbox.vault.storage_vault.settings.show_addresses}</Text>
                                    </TouchableOpacity>
                                    <View style={styles.line} />
                                </>
                            )}
                            {wallet.allowXpub() && (
                                <>
                                    <TouchableOpacity onPress={navigateToXPub}>
                                        <Text bold style={styles.text}>{loc.cypherbox.vault.storage_vault.settings.public_key}</Text>
                                    </TouchableOpacity>
                                    <View style={styles.line} />
                                </>
                            )}
                            <TouchableOpacity onPress={rightToLeft}>
                                <Text bold style={styles.text}>{loc.cypherbox.vault.storage_vault.settings.info}</Text>
                            </TouchableOpacity>
                            <View style={styles.line} />
                            {wallet && !vaultTab && wallet.allowCosignPsbt() && (
                                <>
                                    {/* the phrase as a QR to copy by hand: lets a signing phone sign from the backup by scanning */}
                                    <TouchableOpacity onPress={() => dispatchNavigate('SeedQRBackup', { walletID: wallet.getID() })}>
                                        <Text bold style={styles.text}>{loc.cypherbox.vault.storage_vault.settings.seedqr_backup}</Text>
                                    </TouchableOpacity>
                                    <View style={styles.line} />
                                </>
                            )}
                            {wallet && !vaultTab && wallet.allowCosignPsbt() && (
                                <TouchableOpacity onPress={() => handlePsbtSign()}>
                                    <Text bold style={styles.text}>{loc.send.psbt_sign}</Text>
                                </TouchableOpacity>
                            )}
                            {/* {wallet && !vaultTab && wallet.allowCosignPsbt() && (
                                <TouchableOpacity onPress={() => handlePsbtSign(toStrike)}>
                                    <Text bold style={styles.text}>{"Sign a transaction for Strike"}</Text>
                                </TouchableOpacity>
                            )} */}
                            {wallet && vaultTab && wallet.type === WatchOnlyWallet.type && wallet.isHd() && (
                                <>
                                    <TouchableOpacity onPress={importTransaction}>
                                        <Text bold style={styles.text}>{loc.send.details_adv_import}</Text>
                                    </TouchableOpacity>
                                    <View style={styles.line} />             
                                </>        
                            )}
                            {wallet && wallet.type === WatchOnlyWallet.type && wallet.isHd() && (
                                <TouchableOpacity onPress={importQrTransaction}>
                                    <Text bold style={styles.text}>{loc.send.details_adv_import_qr}</Text>
                                </TouchableOpacity>                                                
                            )}

                            <View style={styles.line} />
                            <TouchableOpacity onPress={handleDeleteButtonTapped}>
                                <Text bold style={StyleSheet.flatten([styles.text, { color: colors.red }])}>{loc.cypherbox.vault.storage_vault.settings.delete}</Text>
                            </TouchableOpacity>
                            <View style={styles.line} />
                        </View>
                    )}
                    {viewType == 0 ?
                        <View style={styles.settingView2}>
                            <TouchableOpacity onPress={leftToRight}>
                                <Image source={Back} style={[styles.backbtn, rtl.mirror]} />
                            </TouchableOpacity>
                            <View style={styles.typeView}>
                                <Text bold style={styles.typeText}>{loc.cypherbox.vault.storage_vault.settings.type}</Text>
                                <Text h3>{wallet.typeReadable}</Text>
                            </View>
                            <View style={styles.typeView}>
                                <Text bold style={styles.typeText}>{loc.cypherbox.vault.storage_vault.settings.transaction_count}</Text>
                                <Text h3>{wallet.getTransactions().length || 0}</Text>
                            </View>
                            {/* compared between the two phones when one of them only signs */}
                            <View style={styles.typeView}>
                                <Text bold style={styles.typeText}>{loc.cypherbox.vault.storage_vault.settings.app_version}</Text>
                                <Text h3>{`${getVersion()} (build ${getBuildNumber()})${buildFlavorTag()}`}</Text>
                            </View>
                            {isAdvancedModeEnabledRender && (
                                <>
                                    <View style={styles.typeView}>
                                        <Text bold style={styles.typeText}>{loc.cypherbox.vault.storage_vault.settings.master_fingerprint}</Text>
                                        <Text h3>{masterFingerprint ?? <ActivityIndicator />}</Text>
                                    </View>
                                    {derivationPath && (
                                        <View style={styles.typeView}>
                                            <Text bold style={styles.typeText}>{loc.cypherbox.vault.storage_vault.settings.derivation_path}</Text>
                                            <Text h3>{derivationPath}</Text>
                                        </View>
                                    )}
                                </>
                            )}
                        </View>
                        :
                        <View style={styles.settingView2}>
                            <View style={styles.backupView}>
                                <TouchableOpacity onPress={leftToRight}>
                                    <Image source={Back} style={[styles.backbtn, rtl.mirror]} />
                                </TouchableOpacity>
                                <Text h4 style={styles.titleBackup}>{loc.cypherbox.vault.storage_vault.settings.write_backup}</Text>
                            </View>
                            <PrivateKeyGenerater callNext={nextClickInitiate} />
                            <Tips />
                        </View>
                    }
                </RNAnimated.View>            
            }
            {/* <Animated.View style={[styles.main, animatedStyle]}>
                <View style={styles.settingView}>
                    <Text bold style={styles.text}>Name Your Vault</Text>
                    <View style={styles.line} />
                    <TouchableOpacity onPress={backupSeedPhraseClickHandler}>
                        <Text bold style={styles.text}>Backup Seed Phrase</Text>
                    </TouchableOpacity>
                    <View style={styles.line} />
                    <Text bold style={styles.text}>Show Addresses</Text>
                    <View style={styles.line} />
                    <Text bold style={styles.text}>Vault’s Public Key (xpub)</Text>
                    <View style={styles.line} />
                    <TouchableOpacity onPress={infoViewClickHandler}>
                        <Text bold style={styles.text}>Info</Text>
                    </TouchableOpacity>
                    <View style={styles.line} />
                    <Text bold style={StyleSheet.flatten([styles.text, { color: colors.red }])}>Delete</Text>
                    <View style={styles.line} />
                </View>
            </Animated.View>
            <Animated.View style={[styles.infoView, animatedStyle2]}>
                <View style={styles.settingView2}>
                    <TouchableOpacity onPress={backClickHandler}>
                        <Image source={Back} style={styles.backbtn} />
                    </TouchableOpacity>
                    <View style={styles.typeView}>
                        <Text bold style={styles.typeText}>Type</Text>
                        <Text h3>HD SegWit (BIP BECH32 Native)</Text>
                    </View>
                    <View style={styles.typeView}>
                        <Text bold style={styles.typeText}>Transaction count</Text>
                        <Text h3>0</Text>
                    </View>
                    <View style={styles.typeView}>
                        <Text bold style={styles.typeText}>Mater fingerprint</Text>
                        <Text h3>78AD4F2A</Text>
                    </View>
                    <View style={styles.typeView}>
                        <Text bold style={styles.typeText}>Derivation path</Text>
                        <Text h3>m/84’/0’/0’</Text>
                    </View>
                </View>
            </Animated.View>
            <Animated.View style={[styles.infoView, animatedStyle3]}>
                <View style={styles.settingView2}>
                    <View style={styles.backupView}>
                        <TouchableOpacity onPress={backClickHandler}>
                            <Image source={Back} style={styles.backbtn} />
                        </TouchableOpacity>
                        <Text h4 style={styles.titleBackup}>Write  this backup copy on a piece of paper</Text>
                    </View>
                    <PrivateKeyGenerater callNext={nextClickInitiate} />
                    <Tips />
                </View>
            </Animated.View> */}

        </Container>
    )
}
