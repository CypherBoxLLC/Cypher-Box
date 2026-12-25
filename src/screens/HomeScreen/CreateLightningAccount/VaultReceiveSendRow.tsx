import { Text } from '@Cypher/component-library';
import { GradientView } from '@Cypher/components';
import screenWidth from '@Cypher/style-guide/screenWidth';
import { shadow } from '@Cypher/style-guide';
import React from 'react';
import { StyleSheet, View } from 'react-native';
import loc from '../../../../loc';

interface Props {
  onReceive(): void;
  onSend(): void;
}

const BUTTON_WIDTH = screenWidth / 2 - 60;

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10, paddingHorizontal: 20 },
  topShadow: {
    shadowOffset: { width: 2, height: 2 },
    shadowRadius: 2,
    shadowOpacity: 2,
    shadowColor: '#555555',
    borderRadius: 25,
    width: BUTTON_WIDTH,
    height: 47,
    justifyContent: 'center',
    alignItems: 'center',
  },
  bottomShadow: {
    shadowOffset: { width: -2, height: -2 },
    shadowRadius: 2,
    shadowOpacity: 0.64,
    shadowColor: '#333333',
    borderRadius: 25,
    width: BUTTON_WIDTH,
    height: 47,
    justifyContent: 'center',
    position: 'absolute',
  },
  button: { shadowColor: '#040404CC', shadowOffset: { width: 8, height: 8 }, shadowOpacity: 0.8, shadowRadius: 16, elevation: 8 },
  gradient: { shadowColor: '#27272C7A', shadowOffset: { width: -8, height: -8 }, shadowOpacity: 0.48, shadowRadius: 12, elevation: 8 },
  label: { ...shadow.text25 },
});

/**
 * The vault Receive and Send pair under the "Unlock Lightning Wallet" card.
 *
 * With no Lightning wallet there is no wallet card carrying its own buttons,
 * so this row is how a vault-only user reaches the receive and send sheets.
 * Home draws it under the card when the card stands alone, and the wallet
 * carousel draws it inside the card's slide when the USDT card shares the
 * carousel with it.
 */
export default function VaultReceiveSendRow({ onReceive, onSend }: Props) {
  return (
    <View style={styles.row}>
      <GradientView
        onPress={onReceive}
        topShadowStyle={styles.topShadow}
        bottomShadowStyle={styles.bottomShadow}
        style={styles.button}
        linearGradientStyle={styles.gradient}
      >
        <Text h3 style={styles.label}>
          {loc.cypherbox.home.receive}
        </Text>
      </GradientView>
      <GradientView
        onPress={onSend}
        topShadowStyle={styles.topShadow}
        bottomShadowStyle={styles.bottomShadow}
        style={styles.button}
        linearGradientStyle={styles.gradient}
      >
        <Text h3 style={styles.label}>
          {loc.cypherbox.home.send}
        </Text>
      </GradientView>
    </View>
  );
}
