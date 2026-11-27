// Expo inlines EXPO_PUBLIC_* variables at build time; this types that access.
declare const process: {
  env: Record<string, string | undefined>;
};
