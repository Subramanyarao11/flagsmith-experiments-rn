export default {
  extends: ['@commitlint/config-conventional'],
  // Dependabot writes long release-note links into commit bodies.
  ignores: [(message) => /^Signed-off-by: dependabot\[bot\]/m.test(message)],
};
