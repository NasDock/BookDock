import { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { getApiClient } from '@bookdock/api-client';
import { useThemeStore } from '../stores';
import { borderRadius, fontSizes, getTheme, spacing } from '../utils/theme';
import type { RootStackParamList } from '../navigation/types';

function extractErrorMessage(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim()) return value;
  if (Array.isArray(value)) {
    const text = value.filter((item): item is string => typeof item === 'string').join('；');
    if (text.trim()) return text;
  }
  return fallback;
}

export function ChangePasswordScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTheme(actualTheme === 'dark');
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = useCallback(async () => {
    setError(null);
    if (!currentPassword) {
      setError('请输入当前密码');
      return;
    }
    if (newPassword.length < 6) {
      setError('新密码长度至少为 6 位');
      return;
    }
    if (newPassword === currentPassword) {
      setError('新密码不能与当前密码相同');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }

    setSubmitting(true);
    try {
      const res = await getApiClient().changePassword(currentPassword, newPassword);
      if (res?.success) {
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        Alert.alert('修改成功', '密码已修改，下次登录请使用新密码。', [
          { text: '确定', onPress: () => navigation.goBack() },
        ]);
      } else {
        setError(extractErrorMessage(res?.message ?? res?.error, '修改失败，请稍后重试'));
      }
    } catch (e: any) {
      const body = e?.response?.data;
      setError(
        extractErrorMessage(
          body?.message ?? body?.error ?? e?.message,
          '修改失败，请稍后重试',
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }, [currentPassword, newPassword, confirmPassword, navigation]);

  const renderField = (
    label: string,
    value: string,
    onChangeText: (text: string) => void,
    placeholder: string,
    secure: boolean,
    onToggleSecure: () => void,
  ) => (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.inputWrapper}>
        <TextInput
          style={styles.input}
          value={value}
          onChangeText={(text) => {
            onChangeText(text);
            if (error) setError(null);
          }}
          placeholder={placeholder}
          placeholderTextColor={theme.colors.textSecondary}
          secureTextEntry={!secure}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!submitting}
        />
        <TouchableOpacity
          style={styles.eyeButton}
          onPress={onToggleSecure}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <Ionicons
            name={secure ? 'eye-off-outline' : 'eye-outline'}
            size={20}
            color={theme.colors.textSecondary}
          />
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Text style={styles.hint}>
          修改密码后，下次登录请使用新密码。新密码长度至少为 6 位。
        </Text>

        <View style={styles.card}>
          {renderField(
            '当前密码',
            currentPassword,
            setCurrentPassword,
            '请输入当前密码',
            showCurrent,
            () => setShowCurrent((v) => !v),
          )}
          {renderField(
            '新密码',
            newPassword,
            setNewPassword,
            '请输入新密码（至少 6 位）',
            showNew,
            () => setShowNew((v) => !v),
          )}
          {renderField(
            '确认新密码',
            confirmPassword,
            setConfirmPassword,
            '请再次输入新密码',
            showConfirm,
            () => setShowConfirm((v) => !v),
          )}

          {error && (
            <View style={styles.errorBox}>
              <Ionicons name="alert-circle-outline" size={16} color={theme.colors.error} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          )}

          <TouchableOpacity
            style={[styles.submitButton, submitting && styles.submitButtonDisabled]}
            onPress={() => void handleSubmit()}
            disabled={submitting}
          >
            {submitting ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Text style={styles.submitButtonText}>修改密码</Text>
            )}
          </TouchableOpacity>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function createStyles(theme: ReturnType<typeof getTheme>) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.colors.background },
    scroll: { padding: spacing.lg },
    hint: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
      lineHeight: 20,
      marginBottom: spacing.lg,
    },
    card: {
      backgroundColor: theme.colors.surface,
      borderRadius: borderRadius.lg,
      padding: spacing.md,
    },
    field: { marginBottom: spacing.md },
    label: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
      marginBottom: spacing.xs,
    },
    inputWrapper: {
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: borderRadius.md,
      backgroundColor: theme.colors.background,
    },
    input: {
      flex: 1,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: theme.colors.text,
      fontSize: fontSizes.md,
    },
    eyeButton: {
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    errorBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginBottom: spacing.md,
    },
    errorText: {
      flex: 1,
      fontSize: fontSizes.sm,
      color: theme.colors.error,
      lineHeight: 18,
    },
    submitButton: {
      backgroundColor: theme.colors.primary,
      paddingVertical: 14,
      borderRadius: borderRadius.lg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    submitButtonDisabled: { opacity: 0.6 },
    submitButtonText: {
      color: '#fff',
      fontSize: fontSizes.md,
      fontWeight: '600',
    },
  });
}
