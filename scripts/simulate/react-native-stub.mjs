// Minimal stand-in for `react-native` when the package runs in Node for the
// session simulator. The simulator injects its own AppState into attach().
export const AppState = {
  currentState: 'active',
  addEventListener() {
    return { remove() {} };
  },
};
