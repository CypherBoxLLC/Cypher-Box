import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import styles from "./styles";
import { Button, ScreenLayout, Text } from "@Cypher/component-library";
import { dispatchNavigate } from "@Cypher/helpers";
import { colors } from "@Cypher/style-guide";
import { PrivateKeyGenerater, SavingVault } from "@Cypher/components";
import useAuthStore from "@Cypher/stores/authStore";
import { dispatchReset } from "@Cypher/helpers/navigation";
import { hotVaultFlowSteps, isUsdtAvailable } from "@Cypher/services/tron/config";
import useRegionGate from "@Cypher/custom-hooks/useRegionGate";
import loc from "../../../loc";

export default function SavingVaultCreated() {
    const [isValidate, setIsValidate] = useState(false);
    const { vaultTab, signingMode } = useAuthStore();
    useRegionGate();
    // A new Hot Vault continues to the USDT screen, since USDT comes with it;
    // a cold vault ends here and goes Home, and so does a seed-signer's seed,
    // which is not a vault and holds no dollars. Where USDT is not available
    // (see isUsdtAvailable) the vault ends here too.
    const continuesToUsdt = !vaultTab && !signingMode && isUsdtAvailable();

    const nextClickHandler = () => {
        console.log('next click');
        if(vaultTab){
            dispatchReset('HomeScreen');
        } else if (continuesToUsdt) {
            // USDT comes with the Hot Vault: its Tron address is derived from
            // the phrase just created. Show what the user got before Home.
            // UsdtSwapsCreated sends isComplete on from there, so Home's
            // post-creation state is unchanged. Cold vaults are watch-only,
            // hold no phrase, and never take this branch.
            dispatchNavigate('UsdtSwapsCreated');
        } else {
            dispatchReset('HomeScreen', {
                isComplete: true
            });    
        }
    }

    const nextClickInitiate = () => {
        setIsValidate(true);
    }

    return (
        <ScreenLayout disableScroll showToolbar progress={2} progressSteps={vaultTab ? 3 : hotVaultFlowSteps()} color={vaultTab ? [colors.cold.gradient1, colors.cold.gradient2] : [colors.green, colors.green]} isBackButton={false} isClose onBackPress={nextClickHandler}>
            <View style={styles.container}>
                <Text style={[styles.title, vaultTab ? { color: colors.coldGreen } : { }]} center>{vaultTab ? loc.cypherbox.vault.saving_vault_created.cold_title : signingMode ? loc.cypherbox.vault.saving_vault_created.seed_title : loc.cypherbox.vault.saving_vault_created.hot_title}</Text>
                {/* what this phone can and can't do with the Cold Vault, said up front rather than inside the paragraph */}
                {vaultTab ? (
                    <Text h4 bold center style={[styles.subtitle, { color: colors.coldGreen }]}>
                        {loc.cypherbox.vault.saving_vault_created.cold_subtitle}
                    </Text>
                ) : null}
                <View style={styles.inner}>
                    {/* a seed-signer's seed isn't a vault, so no vault picture or capsules */}
                    {signingMode && !vaultTab ? null : <SavingVault title={vaultTab ? loc.cypherbox.home.cold_vault : loc.cypherbox.home.hot_vault} />}
                    <ScrollView contentContainerStyle={{ paddingBottom: 100 }}>
                        {signingMode && !vaultTab ? (
                            <Text h4 style={styles.descption}>{loc.cypherbox.vault.saving_vault_created.seed_next_1}
                                {'\n\n'}
                                {loc.cypherbox.vault.saving_vault_created.seed_next_2}
                            </Text>
                        ) : vaultTab ?
                            <>
                                <Text h4 style={[styles.descption, { fontSize: 14, marginTop: 15 }]}>{loc.cypherbox.vault.saving_vault_created.cold_para_1}
                                    {'\n\n'}
                                    {loc.cypherbox.vault.saving_vault_created.cold_warning}
                                    {'\n\n'}
                                    {loc.cypherbox.vault.saving_vault_created.cold_para_3}
                                </Text>
                            </>
                        :
                            <Text h4 style={styles.descption}>{loc.cypherbox.vault.saving_vault_created.seed_reminder}
                                {'\n\n'}
                                {loc.cypherbox.vault.saving_vault_created.hot_para_2}{'\n\n'}{loc.cypherbox.vault.saving_vault_created.hot_para_3}
                            </Text>
                        }
                    </ScrollView>
                </View>
            </View>
            <Button text={continuesToUsdt ? "Next" : loc.cypherbox.vault.saving_vault_created.home}
                onPress={nextClickHandler}
                style={{...styles.button, ...{ backgroundColor: vaultTab ? colors.coldGreen : colors.green, marginTop: vaultTab ? 30 : 0 } }}
                textStyle={styles.btnText}
            />
        </ScreenLayout>
    )
}
