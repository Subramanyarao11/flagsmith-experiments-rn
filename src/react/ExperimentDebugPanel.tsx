import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import type { DurableEvents } from '../createDurableEvents';
import type { DurableEventsEvent } from '../types';
import { useDurableEvents } from './useDurableEvents';

interface ExperimentFlag {
  value?: unknown;
  variant?: string;
  experiment?: { inExperiment?: boolean };
}

export interface ExperimentFlagClient {
  getState(): { flags?: Record<string, ExperimentFlag> };
}

export interface ExperimentDebugPanelProps {
  durable: DurableEvents | null;
  flagsmith: ExperimentFlagClient;
  flagName: string;
  identity?: string;
  defaultOpen?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * Show the current experiment assignment and recent durable queue activity.
 * Reads state directly and never records an exposure.
 */
export function ExperimentDebugPanel({
  durable,
  flagsmith,
  flagName,
  identity,
  defaultOpen = false,
  style,
}: ExperimentDebugPanelProps) {
  const [open, setOpen] = useState(defaultOpen);
  const { queuedEvents, lastEvents, isEnabled } = useDurableEvents(durable);
  const flagKey = flagName.toLowerCase().replace(/ /g, '_');
  const flag = flagsmith.getState().flags?.[flagKey];
  const variant = flag?.variant ?? 'Unknown';
  const value = flag?.value == null ? 'Unknown' : String(flag.value);
  const inExperiment =
    typeof flag?.experiment?.inExperiment === 'boolean'
      ? flag.experiment.inExperiment
        ? 'Yes'
        : 'No'
      : 'Unknown';

  return (
    <View style={[styles.panel, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          open ? 'Hide experiment details' : 'Show experiment details'
        }
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((current) => !current)}
        style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}
      >
        <Text style={styles.toggleText}>
          {open ? 'Hide experiment details' : 'Show experiment details'}
        </Text>
      </Pressable>
      {open && (
        <View style={styles.body}>
          <Row label="Identity" value={identity ?? 'Not provided'} />
          <Row label="Flag" value={flagName} />
          <Row label="Variant" value={variant} />
          <Row label="Value" value={value} />
          <Row label="In experiment" value={inExperiment} />
          <Row
            label="Delivery mode"
            value={
              durable
                ? `Durable queue${isEnabled ? '' : ' (disabled)'}`
                : 'Stock SDK (in memory only)'
            }
          />
          <Row label="Queued events" value={String(queuedEvents)} />
          <Text style={styles.sectionTitle}>Recent queue events</Text>
          {lastEvents.length === 0 ? (
            <Text style={styles.log}>No queue events yet</Text>
          ) : (
            lastEvents.map(({ event, timestamp }, index) => (
              <Text key={`${timestamp}-${index}`} style={styles.log}>
                {`${new Date(timestamp).toLocaleTimeString()}  ${describeEvent(event)}`}
              </Text>
            ))
          )}
          {durable && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Deliver now"
              onPress={() => {
                durable.flush().catch(() => undefined);
              }}
              style={({ pressed }) => [
                styles.action,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.actionText}>Deliver now</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

function describeEvent(event: DurableEventsEvent): string {
  switch (event.type) {
    case 'queued':
      return `queued ${event.events} (${event.queuedEvents} waiting)`;
    case 'delivered':
      return `delivered ${event.events} (HTTP ${event.status})`;
    case 'retry_scheduled':
      return `retry in ${Math.round(event.delayMs / 1000)} s: ${event.reason}`;
    case 'dropped':
      return `dropped ${event.events}: ${event.reason}`;
    case 'passthrough':
      return `sent directly: ${event.reason}`;
  }
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value} selectable>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: 8 },
  toggle: {
    alignItems: 'center',
    backgroundColor: '#e4e4e7',
    borderRadius: 12,
    padding: 12,
  },
  toggleText: { color: '#18181b', fontSize: 14, fontWeight: '600' },
  pressed: { opacity: 0.7 },
  body: { backgroundColor: '#ffffff', borderRadius: 16, padding: 16, gap: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  label: { color: '#71717a', fontSize: 13 },
  value: {
    color: '#18181b',
    flexShrink: 1,
    fontSize: 13,
    textAlign: 'right',
  },
  sectionTitle: { color: '#52525b', fontSize: 12, fontWeight: '600' },
  log: { color: '#3f3f46', fontFamily: 'Menlo', fontSize: 11 },
  action: {
    alignItems: 'center',
    borderColor: '#d4d4d8',
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
  },
  actionText: { color: '#18181b', fontSize: 13, fontWeight: '600' },
});
