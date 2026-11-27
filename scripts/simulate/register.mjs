// Resolves `react-native` to a small stub so the package source can run in Node.
// Synchronous hooks apply to both `import` and `require` (Node 22.15+).
// Used with: node --import tsx --import ./scripts/simulate/register.mjs ...
import { registerHooks } from 'node:module';

const stub = new URL('./react-native-stub.mjs', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react-native') {
      return { url: stub, format: 'module', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
