import {
  act,
  render,
  screen,
  userEvent,
  waitFor,
} from '@testing-library/react-native';
import type { DurableEvents } from '../../createDurableEvents';
import type { DurableEventsEvent } from '../../types';
import {
  ExperimentDebugPanel,
  type ExperimentFlagClient,
} from '../ExperimentDebugPanel';

const flagsmith: ExperimentFlagClient = {
  getState: () => ({
    flags: {
      checkout_button: {
        value: 'treatment_value',
        variant: 'treatment',
        experiment: { inExperiment: true },
      },
    },
  }),
};

function createDurableMock() {
  let listener: ((event: DurableEventsEvent) => void) | undefined;
  const durable = {
    isEnabled: jest.fn(() => true),
    getQueuedEventCount: jest.fn(async () => 3),
    subscribe: jest.fn((callback: (event: DurableEventsEvent) => void) => {
      listener = callback;
      return jest.fn();
    }),
    flush: jest.fn(async () => undefined),
  } as unknown as DurableEvents;

  return {
    durable,
    emit(event: DurableEventsEvent) {
      listener?.(event);
    },
  };
}

describe('ExperimentDebugPanel', () => {
  it('renders experiment details with stock delivery', async () => {
    await render(
      <ExperimentDebugPanel
        durable={null}
        flagsmith={flagsmith}
        flagName="checkout_button"
        identity="shopper_1"
        defaultOpen
      />
    );

    expect(screen.getByText('shopper_1')).toBeOnTheScreen();
    expect(screen.getByText('treatment')).toBeOnTheScreen();
    expect(screen.getByText('treatment_value')).toBeOnTheScreen();
    expect(screen.getByText('Yes')).toBeOnTheScreen();
    expect(screen.getByText('Stock SDK (in memory only)')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Deliver now' })).toBeNull();
  });

  it('renders durable status and flushes when requested', async () => {
    const mock = createDurableMock();
    await render(
      <ExperimentDebugPanel
        durable={mock.durable}
        flagsmith={flagsmith}
        flagName="checkout_button"
        defaultOpen
      />
    );

    expect(screen.getByText('Not provided')).toBeOnTheScreen();
    expect(screen.getByText('Durable queue')).toBeOnTheScreen();
    await waitFor(() => expect(screen.getByText('3')).toBeOnTheScreen());

    const user = userEvent.setup();
    await user.press(screen.getByRole('button', { name: 'Deliver now' }));
    expect(mock.durable.flush).toHaveBeenCalledTimes(1);

    await act(async () =>
      mock.emit({ type: 'queued', events: 1, queuedEvents: 4 })
    );
    expect(screen.getByText(/queued 1 \(4 waiting\)/)).toBeOnTheScreen();
  });
});
