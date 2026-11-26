import type { PropsWithChildren, ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";

export function Page({ children }: PropsWithChildren) {
  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

export function Panel({ children }: PropsWithChildren) {
  return <View style={styles.panel}>{children}</View>;
}

export function Title({ children }: { children: ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

export function Body({ children }: { children: ReactNode }) {
  return <Text style={styles.body}>{children}</Text>;
}

export function Label({ children }: { children: ReactNode }) {
  return <Text style={styles.label}>{children}</Text>;
}

export function Field({
  label,
  value,
  onChangeText,
  placeholder,
  keyboardType,
  multiline = false,
  secureTextEntry = false,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  keyboardType?: "default" | "email-address" | "numeric";
  multiline?: boolean;
  secureTextEntry?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Label>{label}</Label>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize={keyboardType === "email-address" ? "none" : "sentences"}
        keyboardType={keyboardType}
        multiline={multiline}
        onChangeText={onChangeText}
        placeholder={placeholder}
        secureTextEntry={secureTextEntry}
        style={[styles.input, multiline && styles.multiline]}
        value={value}
      />
    </View>
  );
}

export function Button({
  title,
  onPress,
  disabled = false,
  secondary = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, secondary && styles.secondaryButton, disabled && styles.disabled]}
    >
      <Text style={[styles.buttonText, secondary && styles.secondaryButtonText]}>{title}</Text>
    </Pressable>
  );
}

export function Feedback({ text, error = false }: { text: string; error?: boolean }) {
  if (!text) return null;
  return <Text accessibilityLiveRegion="polite" style={error ? styles.error : styles.feedback}>{text}</Text>;
}

export function Loading() {
  return <ActivityIndicator color="#176b57" />;
}

export const styles = StyleSheet.create({
  page: { flexGrow: 1, backgroundColor: "#f2f6f5", padding: 18, gap: 14 },
  panel: { backgroundColor: "#fff", borderRadius: 14, padding: 16, gap: 12, borderWidth: 1, borderColor: "#dce7e3" },
  title: { color: "#143d34", fontSize: 22, fontWeight: "700" },
  body: { color: "#36534c", fontSize: 15, lineHeight: 21 },
  label: { color: "#143d34", fontSize: 14, fontWeight: "600" },
  field: { gap: 6 },
  input: { borderWidth: 1, borderColor: "#b9ccc5", borderRadius: 9, backgroundColor: "#fff", color: "#183b33", padding: 12 },
  multiline: { minHeight: 88, textAlignVertical: "top" },
  button: { minHeight: 46, justifyContent: "center", alignItems: "center", backgroundColor: "#176b57", borderRadius: 9, paddingHorizontal: 14 },
  secondaryButton: { backgroundColor: "#e5efeb", borderWidth: 1, borderColor: "#bbd0c8" },
  disabled: { opacity: 0.55 },
  buttonText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  secondaryButtonText: { color: "#185344" },
  feedback: { color: "#185344", fontSize: 14 },
  error: { color: "#a52626", fontSize: 14 },
});
