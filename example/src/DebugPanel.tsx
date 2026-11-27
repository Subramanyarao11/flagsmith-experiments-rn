import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { DurableEventsEvent } from '@subramanyarao11/flagsmith-experiments-rn';
import type { Session } from './experiment';
import { Button } from './Button';

const describe = (event: DurableEventsEvent): string => {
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
};

/** Shows what the experiment and the event queue are doing, for demos. */
export function DebugPanel({
  session,
  onNewShopper,
}: {
  session: Session;
  onNewShopper: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [queued, setQueued] = useState(0);
  const [log, setLog] = useState<string[]>([]);
  const { durable } = session;

  useEffect(() => {
    if (!durable) {
      return undefined;
    }
    const refresh = () => durable.getQueuedEventCount().then(setQueued);
    refresh();
    return durable.subscribe((event) => {
      const time = new Date().toLocaleTimeString();
      setLog((lines) => [`${time}  ${describe(event)}`, ...lines].slice(0, 8));
      refresh();
    });
  }, [durable]);

  return (
    <View style={styles.panel}>
      <Button
        variant="secondary"
        label={open ? 'Hide experiment details' : 'Show experiment details'}
        onPress={() => setOpen((value) => !value)}
      />
      {open && (
        <View style={styles.body}>
          <Row label="Shopper" value={session.userId} />
          <Row
            label="Variant"
            value={`${session.variant}${session.inExperiment ? '' : ' (not in experiment)'}`}
          />
          <Row
            label="Event delivery"
            value={
              durable
                ? `durable queue, ${queued} waiting`
                : 'stock SDK, in memory only'
            }
          />
          {log.map((line, index) => (
            <Text key={`${index}-${line}`} style={styles.log}>
              {line}
            </Text>
          ))}
          {durable && (
            <Button
              variant="secondary"
              label="Deliver now"
              onPress={() => durable.flush()}
            />
          )}
          <Button
            variant="secondary"
            label="Start as a new shopper"
            onPress={onNewShopper}
          />
        </View>
      )}
    </View>
  );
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
  body: { backgroundColor: '#ffffff', borderRadius: 16, padding: 16, gap: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  label: { fontSize: 13, color: '#71717a' },
  value: { fontSize: 13, color: '#18181b', flexShrink: 1, textAlign: 'right' },
  log: { fontFamily: 'Menlo', fontSize: 11, color: '#3f3f46' },
});
