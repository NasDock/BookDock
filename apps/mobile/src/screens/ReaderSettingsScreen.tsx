import { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useReaderStore, useThemeStore } from '../stores';
import { borderRadius, fontSizes, getTheme, spacing } from '../utils/theme';
import { FONT_OPTIONS, READER_THEMES } from '../utils/readerConfig';

export function ReaderSettingsScreen() {
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTheme(actualTheme === 'dark');
  const readerStore = useReaderStore();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const renderStepper = (
    label: string,
    valueText: string,
    onDecrease: () => void,
    onIncrease: () => void,
    canDecrease: boolean,
    canIncrease: boolean,
  ) => (
    <View style={styles.settingRow}>
      <Text style={styles.settingLabel}>{label}</Text>
      <View style={styles.stepper}>
        <TouchableOpacity
          style={[styles.stepperButton, !canDecrease && styles.disabled]}
          disabled={!canDecrease}
          onPress={onDecrease}
        >
          <Text style={styles.stepperButtonText}>-</Text>
        </TouchableOpacity>
        <Text style={styles.stepperValue}>{valueText}</Text>
        <TouchableOpacity
          style={[styles.stepperButton, !canIncrease && styles.disabled]}
          disabled={!canIncrease}
          onPress={onIncrease}
        >
          <Text style={styles.stepperButtonText}>+</Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.hint}>
          阅读设置会同步应用到阅读器，修改后即时生效并自动保存。
        </Text>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>阅读方式</Text>
          <View style={styles.chipRow}>
            {([
              { value: 'scroll', label: '上下滚动' },
              { value: 'page', label: '左右翻页' },
            ] as const).map((opt) => {
              const active = readerStore.readingMode === opt.value;
              return (
                <TouchableOpacity
                  key={opt.value}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => readerStore.setReadingMode(opt.value)}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>阅读底色</Text>
          <View style={styles.themeRow}>
            {READER_THEMES.map((tm) => {
              const active = readerStore.mode === tm.key;
              return (
                <TouchableOpacity
                  key={tm.key}
                  style={[
                    styles.themeChip,
                    { backgroundColor: tm.bg, borderColor: active ? theme.colors.primary : theme.colors.border },
                    active && styles.themeChipActive,
                  ]}
                  onPress={() => readerStore.setMode(tm.key)}
                >
                  <Text style={[styles.themeChipText, { color: tm.text }]}>{tm.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>字体</Text>
          <View style={styles.chipRow}>
            {FONT_OPTIONS.map((font) => {
              const active = readerStore.fontFamily === font.value;
              return (
                <TouchableOpacity
                  key={font.label}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => readerStore.setFontFamily(font.value)}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {font.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        <View style={styles.card}>
          {renderStepper(
            '字体大小',
            `${readerStore.fontSize}px`,
            () => readerStore.setFontSize(Math.max(12, readerStore.fontSize - 2)),
            () => readerStore.setFontSize(Math.min(32, readerStore.fontSize + 2)),
            readerStore.fontSize > 12,
            readerStore.fontSize < 32,
          )}
          <View style={styles.divider} />
          {renderStepper(
            '行间距',
            readerStore.lineHeight.toFixed(1),
            () => readerStore.setLineHeight(Math.max(1, Number((readerStore.lineHeight - 0.2).toFixed(1)))),
            () => readerStore.setLineHeight(Math.min(3, Number((readerStore.lineHeight + 0.2).toFixed(1)))),
            readerStore.lineHeight > 1,
            readerStore.lineHeight < 3,
          )}
          <View style={styles.divider} />
          {renderStepper(
            '页边距',
            `${readerStore.margin}px`,
            () => readerStore.setMargin(Math.max(8, readerStore.margin - 4)),
            () => readerStore.setMargin(Math.min(48, readerStore.margin + 4)),
            readerStore.margin > 8,
            readerStore.margin < 48,
          )}
          {readerStore.readingMode === 'scroll' && (
            <>
              <View style={styles.divider} />
              {renderStepper(
                '自动翻页速度',
                `${readerStore.autoScrollSpeed}`,
                () => readerStore.setAutoScrollSpeed(Math.max(1, readerStore.autoScrollSpeed - 5)),
                () => readerStore.setAutoScrollSpeed(Math.min(100, readerStore.autoScrollSpeed + 5)),
                readerStore.autoScrollSpeed > 1,
                readerStore.autoScrollSpeed < 100,
              )}
            </>
          )}
        </View>

        <TouchableOpacity
          style={styles.resetButton}
          onPress={() => readerStore.resetToDefaults()}
        >
          <Text style={styles.resetButtonText}>恢复默认设置</Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
}

function createStyles(theme: ReturnType<typeof getTheme>) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.colors.background },
    scroll: { padding: spacing.md, paddingBottom: spacing.xl },
    hint: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
      lineHeight: 20,
      marginBottom: spacing.md,
    },
    card: {
      backgroundColor: theme.colors.surface,
      borderRadius: borderRadius.lg,
      padding: spacing.md,
      marginBottom: spacing.md,
    },
    sectionTitle: {
      fontSize: fontSizes.sm,
      fontWeight: '600',
      color: theme.colors.textSecondary,
      marginBottom: spacing.sm,
    },
    chipRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    chip: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: borderRadius.md,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.background,
    },
    chipActive: {
      borderColor: theme.colors.primary,
      backgroundColor: theme.colors.primary + '20',
    },
    chipText: {
      fontSize: fontSizes.sm,
      color: theme.colors.text,
    },
    chipTextActive: {
      color: theme.colors.primary,
      fontWeight: '600',
    },
    themeRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    themeChip: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: spacing.md,
      borderRadius: borderRadius.md,
      borderWidth: 1,
    },
    themeChipActive: {
      borderWidth: 2,
    },
    themeChipText: {
      fontSize: fontSizes.sm,
      fontWeight: '600',
    },
    settingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: spacing.sm,
    },
    settingLabel: {
      fontSize: fontSizes.md,
      color: theme.colors.text,
    },
    stepper: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    stepperButton: {
      width: 36,
      height: 36,
      borderRadius: borderRadius.md,
      borderWidth: 1,
      borderColor: theme.colors.border,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.background,
    },
    stepperButtonText: {
      fontSize: fontSizes.lg,
      color: theme.colors.text,
      lineHeight: 22,
    },
    stepperValue: {
      minWidth: 52,
      textAlign: 'center',
      fontSize: fontSizes.md,
      fontWeight: '600',
      color: theme.colors.text,
    },
    disabled: {
      opacity: 0.35,
    },
    divider: {
      height: 1,
      backgroundColor: theme.colors.border,
    },
    resetButton: {
      alignSelf: 'center',
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm + 2,
      borderRadius: borderRadius.lg,
      borderWidth: 1,
      borderColor: theme.colors.border,
      marginTop: spacing.sm,
    },
    resetButtonText: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
    },
  });
}
