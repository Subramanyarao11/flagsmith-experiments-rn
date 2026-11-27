import { Text, View, StyleSheet } from 'react-native';
import { DEFAULTS } from '@subramanyarao11/flagsmith-experiments-rn';

// Placeholder until the experiment demo lands: proves the package resolves.
export default function App() {
  return (
    <View style={styles.container}>
      <Text>flagsmith-experiments-rn</Text>
      <Text>Queue holds up to {DEFAULTS.maxQueuedEvents} events</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
