import { Pressable, StyleSheet, Text } from 'react-native';

export function Button({
  label,
  onPress,
  disabled,
  variant = 'primary',
  testID,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'secondary';
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        variant === 'secondary' && styles.secondary,
        (pressed || disabled) && styles.pressed,
      ]}
    >
      <Text
        style={[styles.label, variant === 'secondary' && styles.labelSecondary]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    backgroundColor: '#18181b',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 8,
  },
  secondary: { backgroundColor: '#e4e4e7' },
  pressed: { opacity: 0.6 },
  label: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
  labelSecondary: { color: '#18181b' },
});
