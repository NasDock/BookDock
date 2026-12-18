import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Slider from '@react-native-community/slider';
import { Ionicons } from '@expo/vector-icons';
import { getApiClient, type TTSProvider, type TTSVoice } from '@bookdock/api-client';
import { pickDefaultVoiceId } from '@bookdock/tts';
import { useTTSStore, useThemeStore } from '../stores';
import { borderRadius, fontSizes, getTheme, spacing } from '../utils/theme';

const SPEED_OPTIONS = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];

function providerLabel(name: string): string {
  if (name === 'edge') return 'Microsoft Edge TTS';
  if (name === 'mi') return '小米 TTS';
  return name;
}

function formatVoiceName(voice: TTSVoice): string {
  const name = voice.name || '';
  if (!name) return '默认';
  return name.length > 20 ? name.slice(0, 18) + '...' : name;
}

export function TTSSettingsScreen() {
  const actualTheme = useThemeStore((state) => state.actualTheme);
  const theme = getTheme(actualTheme === 'dark');
  const styles = useMemo(() => createStyles(theme), [theme]);

  const selectedProvider = useTTSStore((state) => state.selectedProvider);
  const selectedVoice = useTTSStore((state) => state.selectedVoice);
  const playbackRate = useTTSStore((state) => state.playbackRate);
  const volume = useTTSStore((state) => state.volume);

  const provider = selectedProvider || 'edge';
  const [providers, setProviders] = useState<TTSProvider[]>([]);
  const [voices, setVoices] = useState<TTSVoice[]>([]);
  const [loadingProviders, setLoadingProviders] = useState(true);
  const [loadingVoices, setLoadingVoices] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const handleRetry = useCallback(() => {
    setErrorMessage(null);
    setRetryTick((n) => n + 1);
  }, []);

  // 加载 TTS 服务商列表，并在已保存的服务商不可用时回退到第一个已启用的服务商
  useEffect(() => {
    let cancelled = false;
    setLoadingProviders(true);
    (async () => {
      try {
        const res = await getApiClient().getTtsProviders();
        if (cancelled) return;
        const list =
          res.success && res.data && Array.isArray(res.data.providers)
            ? res.data.providers
            : [];
        setProviders(list);
        if (list.length > 0) {
          const enabled = list.filter((p) => p.enabled);
          const current = useTTSStore.getState().selectedProvider || 'edge';
          if (enabled.length > 0 && !enabled.some((p) => p.name === current)) {
            const fallback = enabled[0]?.name || 'edge';
            useTTSStore.getState().setSelectedProvider(fallback);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(
            (err as Error)?.message
              ? `加载 TTS 服务商失败：${(err as Error).message}`
              : '加载 TTS 服务商失败，请检查网络或后端服务',
          );
        }
      } finally {
        if (!cancelled) setLoadingProviders(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [retryTick]);

  // 服务商变化时重新加载音色列表，并在当前音色失效时选择默认音色
  useEffect(() => {
    let cancelled = false;
    setLoadingVoices(true);
    (async () => {
      try {
        const res = await getApiClient().getVoices(provider);
        if (cancelled) return;
        if (!res.success) {
          setVoices([]);
          setErrorMessage(res.error || '加载音色列表失败，请稍后重试');
          return;
        }
        const list = Array.isArray(res.data) ? res.data : [];
        setVoices(list);
        const current = useTTSStore.getState().selectedVoice;
        if (!current || !list.some((v) => v.id === current.id)) {
          const defaultId = pickDefaultVoiceId(list);
          const defaultVoice = list.find((v) => v.id === defaultId) || null;
          useTTSStore.getState().setSelectedVoice(defaultVoice);
        }
        setErrorMessage(null);
      } catch (err) {
        if (!cancelled) {
          setVoices([]);
          setErrorMessage(
            (err as Error)?.message
              ? `加载音色列表失败：${(err as Error).message}`
              : '加载音色列表失败，请稍后重试',
          );
        }
      } finally {
        if (!cancelled) setLoadingVoices(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [provider, retryTick]);

  const handleProviderChange = useCallback((name: string) => {
    if (name === provider) return;
    useTTSStore.getState().setSelectedProvider(name);
    // 音色 ID 按服务商区分，切换服务商后由上方 effect 重新选择默认音色
    useTTSStore.getState().setSelectedVoice(null);
  }, [provider]);

  const handleVoiceSelect = useCallback((voice: TTSVoice) => {
    useTTSStore.getState().setSelectedVoice(voice);
  }, []);

  const handleRateChange = useCallback((rate: number) => {
    useTTSStore.getState().setPlaybackRate(rate);
  }, []);

  const handleVolumeChange = useCallback((value: number) => {
    useTTSStore.getState().setVolume(Math.max(0, Math.min(1, Number(value.toFixed(2)))));
  }, []);

  const currentProvider = providers.find((p) => p.name === provider);

  const displayVoices = useMemo(() => {
    const zhVoices = voices.filter((v) =>
      (v.language || v.lang || '').toLowerCase().startsWith('zh'),
    );
    return zhVoices.length > 0 ? zhVoices : voices;
  }, [voices]);

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.hint}>
          配置语音朗读的默认服务商、音色、语速与音量，修改后会自动保存并应用到听书播放器。
        </Text>

        {errorMessage && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{errorMessage}</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={handleRetry}>
              <Text style={styles.retryBtnText}>重试</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* TTS 服务商 */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>TTS 服务商</Text>
          {loadingProviders ? (
            <ActivityIndicator color={theme.colors.primary} style={styles.loading} />
          ) : (
            <View style={styles.chipRow}>
              {(providers.length > 0
                ? providers
                : [{ name: 'edge', enabled: true, status: '' } as unknown as TTSProvider]
              ).map((p) => {
                const active = provider === p.name;
                return (
                  <TouchableOpacity
                    key={p.name}
                    disabled={!p.enabled}
                    onPress={() => handleProviderChange(p.name)}
                    style={[
                      styles.chip,
                      active && styles.chipActive,
                      !p.enabled && styles.chipDisabled,
                    ]}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>
                      {providerLabel(p.name)}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}
          {currentProvider?.status === 'needs_config' && (
            <Text style={styles.warningText}>
              该服务商尚未配置 API Key，朗读时可能失败。
            </Text>
          )}
        </View>

        {/* 音色 */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>音色</Text>
          {loadingVoices ? (
            <ActivityIndicator color={theme.colors.primary} style={styles.loading} />
          ) : displayVoices.length === 0 ? (
            <View style={styles.emptyRow}>
              <Text style={styles.emptyText}>
                暂无可用音色，请检查后端 TTS 服务是否正常
              </Text>
              <TouchableOpacity style={styles.retryBtn} onPress={handleRetry}>
                <Text style={styles.retryBtnText}>重新加载</Text>
              </TouchableOpacity>
            </View>
          ) : (
            displayVoices.map((voice) => {
              const active = selectedVoice?.id === voice.id;
              return (
                <TouchableOpacity
                  key={voice.id}
                  style={[styles.voiceRow, active && styles.voiceRowActive]}
                  onPress={() => handleVoiceSelect(voice)}
                >
                  <View style={styles.voiceInfo}>
                    <Text style={[styles.voiceName, active && styles.voiceNameActive]}>
                      {formatVoiceName(voice)}
                    </Text>
                    <Text style={styles.voiceLang}>
                      {voice.language || voice.lang || 'zh-CN'}
                    </Text>
                  </View>
                  {active && (
                    <Ionicons
                      name="checkmark-circle"
                      size={22}
                      color={theme.colors.primary}
                    />
                  )}
                </TouchableOpacity>
              );
            })
          )}
        </View>

        {/* 语速 */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.sectionTitle}>默认语速</Text>
            <Text style={styles.valueText}>{playbackRate}x</Text>
          </View>
          <View style={styles.chipRow}>
            {SPEED_OPTIONS.map((rate) => {
              const active = Math.abs(playbackRate - rate) < 0.001;
              return (
                <TouchableOpacity
                  key={rate}
                  style={[styles.speedChip, active && styles.chipActive]}
                  onPress={() => handleRateChange(rate)}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {rate}x
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        {/* 音量 */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.sectionTitle}>默认音量</Text>
            <Text style={styles.valueText}>{Math.round(volume * 100)}%</Text>
          </View>
          <Slider
            style={styles.slider}
            minimumValue={0}
            maximumValue={1}
            step={0.05}
            value={volume}
            onValueChange={handleVolumeChange}
            minimumTrackTintColor={theme.colors.primary}
            maximumTrackTintColor={theme.colors.border}
            thumbTintColor={theme.colors.primary}
          />
          <View style={styles.sliderLabels}>
            <Text style={styles.sliderLabel}>静音</Text>
            <Text style={styles.sliderLabel}>最大</Text>
          </View>
        </View>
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
    errorBox: {
      backgroundColor: theme.colors.error + '15',
      borderRadius: borderRadius.md,
      padding: spacing.sm,
      marginBottom: spacing.md,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    errorText: {
      flex: 1,
      fontSize: fontSizes.sm,
      color: theme.colors.error,
    },
    retryBtn: {
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: borderRadius.md,
      borderWidth: 1,
      borderColor: theme.colors.primary,
    },
    retryBtnText: {
      fontSize: fontSizes.sm,
      color: theme.colors.primary,
      fontWeight: '600',
    },
    emptyRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingVertical: spacing.sm,
    },
    card: {
      backgroundColor: theme.colors.surface,
      borderRadius: borderRadius.lg,
      padding: spacing.md,
      marginBottom: spacing.md,
    },
    cardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: spacing.sm,
    },
    sectionTitle: {
      fontSize: fontSizes.sm,
      fontWeight: '600',
      color: theme.colors.textSecondary,
      marginBottom: spacing.sm,
    },
    loading: {
      marginVertical: spacing.md,
    },
    emptyText: {
      fontSize: fontSizes.sm,
      color: theme.colors.textSecondary,
      paddingVertical: spacing.sm,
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
    chipDisabled: {
      opacity: 0.4,
    },
    chipText: {
      fontSize: fontSizes.sm,
      color: theme.colors.text,
    },
    chipTextActive: {
      color: theme.colors.primary,
      fontWeight: '600',
    },
    warningText: {
      fontSize: fontSizes.xs,
      color: theme.colors.warning,
      marginTop: spacing.sm,
    },
    voiceRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: spacing.sm + 2,
      paddingHorizontal: spacing.sm,
      borderRadius: borderRadius.md,
      borderWidth: 1,
      borderColor: 'transparent',
      marginBottom: spacing.xs,
    },
    voiceRowActive: {
      borderColor: theme.colors.primary,
      backgroundColor: theme.colors.primary + '15',
    },
    voiceInfo: {
      flex: 1,
      marginRight: spacing.sm,
    },
    voiceName: {
      fontSize: fontSizes.md,
      color: theme.colors.text,
    },
    voiceNameActive: {
      color: theme.colors.primary,
      fontWeight: '600',
    },
    voiceLang: {
      fontSize: fontSizes.xs,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    valueText: {
      fontSize: fontSizes.md,
      fontWeight: '600',
      color: theme.colors.primary,
      marginBottom: spacing.sm,
    },
    speedChip: {
      minWidth: 60,
      alignItems: 'center',
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
      borderRadius: borderRadius.md,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.background,
    },
    slider: {
      width: '100%',
      height: 36,
    },
    sliderLabels: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginTop: spacing.xs,
    },
    sliderLabel: {
      fontSize: fontSizes.xs,
      color: theme.colors.textSecondary,
    },
  });
}
