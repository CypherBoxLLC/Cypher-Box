import React, { useState, useCallback, useEffect } from "react";
import { Text, ScreenLayout } from "@Cypher/component-library";
import { CustomFlatList, GradientView } from "@Cypher/components";
import styles from "./styles";
import Tabs from "./Tabs";
import Vault from "./Vault";
import History from "./History";
import Settings from "./Settings";
import Capsules from "./Capsules";
import ListView from "./ListView";
import { useRoute } from "@react-navigation/native";
import useAuthStore from "@Cypher/stores/authStore";
import loc from "../../../loc";



const HotStorageVault = ({ _, route }: any) => {
    const { wallet, matchedRate, currency, to = null, toStrike = null, sale = null } = useRoute().params as { wallet: any, matchedRate: string, currency: string, to: null | string, toStrike: null | string, sale: any };
    const [selectedTab, setSelectedTab] = useState(0);
    const [utxo, setUtxo] = useState(null);
    const { vaultTab } = useAuthStore();

    useEffect(() => {
        // A sale lands here to pick the coins that pay it, so it opens on the
        // capsules tab the same way a pending send does.
        if (to || toStrike || sale) {
            setSelectedTab(1)
        }
    }, [to, toStrike, sale])


    const onChangeSelectedTab = useCallback((id: number) => {
        setSelectedTab(id);
    }, []);

    const renderView = useCallback(() => {
        // LayoutAnimation.linear();
        switch (selectedTab) {
            case 0:
                return <Vault wallet={wallet} matchedRate={matchedRate} setSelectedTab={setSelectedTab} />;
            case 1:
                return <Capsules wallet={wallet} currency={currency} matchedRate={matchedRate} to={to} toStrike={toStrike} vaultTab={vaultTab} sale={sale} />;
            case 2:
                return <History wallet={wallet} matchedRate={matchedRate} vaultTab={vaultTab} />;
            case 3:
                return <Settings wallet={wallet} currency={currency} matchedRate={matchedRate} vaultTab={vaultTab} to={to} toStrike={toStrike} />;
            default:
                return <Vault wallet={wallet} matchedRate={matchedRate} setSelectedTab={setSelectedTab} />;
        }
    }, [selectedTab, vaultTab, wallet, matchedRate, to, toStrike, sale]);

    return (
        <ScreenLayout
            showToolbar
            title={vaultTab ? loc.cypherbox.vault.storage_vault.screen.cold_title : loc.cypherbox.vault.storage_vault.screen.hot_title}
            disableScroll
            style={{ paddingBottom: 20 }}
        >
            <Tabs onChangeSelectedTab={onChangeSelectedTab} selectedTab={selectedTab} vaultTab={vaultTab} />
            {renderView()}
        </ScreenLayout>
    );
}

export default HotStorageVault;
