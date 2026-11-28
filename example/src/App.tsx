import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ExperimentDebugPanel } from '@subramanyarao11/flagsmith-experiments-rn/react';
import { Button } from './Button';
import {
  FLAG_NAME,
  PURCHASE_EVENT,
  readConfig,
  type AppConfig,
} from './config';
import {
  recordGroundTruth,
  resetUserId,
  startSession,
  type Session,
} from './experiment';

const PRODUCT = {
  name: 'Trail Runner Backpack',
  detail: '22 L · water-resistant · lifetime warranty',
  price: 49,
};

type Screen = 'shop' | 'placing' | 'thanks';

export default function App() {
  const config = readConfig();
  return (
    <SafeAreaProvider>
      {'missing' in config ? (
        <SetupNeeded missing={config.missing} />
      ) : (
        <Shop config={config} />
      )}
    </SafeAreaProvider>
  );
}

function Shop({ config }: { config: AppConfig }) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>('shop');
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    let active = true;
    let current: Session | null = null;
    setSession(null);
    setError(null);
    startSession(config)
      .then((started) => {
        current = started;
        if (active) {
          setSession(started);
        } else {
          started.dispose();
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      });
    return () => {
      active = false;
      current?.dispose();
    };
  }, [config, generation]);

  const buy = useCallback(async () => {
    if (!session) {
      return;
    }
    setScreen('placing');
    session.flagsmith.trackEvent(PURCHASE_EVENT, { value: PRODUCT.price });
    await recordGroundTruth(config, session, PRODUCT.price);
    setScreen('thanks');
  }, [config, session]);

  const newShopper = useCallback(async () => {
    await resetUserId();
    setScreen('shop');
    setGeneration((value) => value + 1);
  }, []);

  if (error) {
    return (
      <Centered>
        <Text style={styles.title}>Could not reach Flagsmith</Text>
        <Text style={styles.muted}>{error}</Text>
        <Button label="Try again" onPress={() => setGeneration((v) => v + 1)} />
      </Centered>
    );
  }
  if (!session) {
    return (
      <Centered>
        <ActivityIndicator />
      </Centered>
    );
  }

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={styles.content}>
        {screen === 'thanks' ? (
          <View style={styles.card}>
            <Text testID="order-confirmed" style={styles.title}>
              Thanks for your order
            </Text>
            <Text style={styles.muted}>
              Your {PRODUCT.name} is on its way. You can close the app now.
            </Text>
            <Button label="Back to shop" onPress={() => setScreen('shop')} />
          </View>
        ) : (
          <View style={styles.card}>
            <View style={styles.productImage}>
              <Text style={styles.productEmoji}>🎒</Text>
            </View>
            <Text style={styles.title}>{PRODUCT.name}</Text>
            <Text style={styles.muted}>{PRODUCT.detail}</Text>
            <Text style={styles.price}>${PRODUCT.price}</Text>
            <Button
              testID="buy-now"
              label={screen === 'placing' ? 'Placing order…' : 'Buy now'}
              disabled={screen === 'placing'}
              onPress={buy}
            />
          </View>
        )}
        <ExperimentDebugPanel
          durable={session.durable}
          flagsmith={session.flagsmith}
          flagName={FLAG_NAME}
          identity={session.userId}
        />
        <Button
          testID="new-shopper"
          variant="secondary"
          label="Start as a new shopper"
          onPress={newShopper}
        />
      </ScrollView>
    </SafeAreaView>
  );
}

function SetupNeeded({ missing }: { missing: string[] }) {
  return (
    <Centered>
      <Text style={styles.title}>Configuration needed</Text>
      <Text style={styles.muted}>
        Copy example/.env.example to example/.env and set:
      </Text>
      {missing.map((name) => (
        <Text key={name} style={styles.code}>
          {name}
        </Text>
      ))}
    </Centered>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <View style={[styles.screen, styles.centered]}>{children}</View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f4f4f5' },
  centered: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 12,
  },
  content: { padding: 16, gap: 16 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 20,
    gap: 8,
  },
  productImage: {
    height: 180,
    borderRadius: 12,
    backgroundColor: '#e4e4e7',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  productEmoji: { fontSize: 72 },
  title: { fontSize: 20, fontWeight: '600', color: '#18181b' },
  muted: { fontSize: 15, color: '#52525b', textAlign: 'left' },
  price: {
    fontSize: 24,
    fontWeight: '700',
    color: '#18181b',
    marginVertical: 8,
  },
  code: { fontFamily: 'Menlo', fontSize: 13, color: '#18181b' },
});
