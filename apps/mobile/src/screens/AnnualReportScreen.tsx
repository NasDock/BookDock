import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { captureRef } from 'react-native-view-shot';
import * as MediaLibrary from 'expo-media-library';
import { getApiClient, type AnnualReport } from '@bookdock/api-client';
import {
  buildReportPages,
  formatDuration,
  paletteForPage,
  type PagePalette,
  type ReportPage,
} from '@bookdock/annual-report';
import { getCoverImageUrl } from '../services/api';
import { ensurePlayEventRecorder } from '../utils/playEvents';
import type { RootStackParamList } from '../navigation/types';

const LONG_W = 360;
const LONG_H = 640;

function RankRow({
  row,
  i,
  palette,
  s,
}: {
  row: NonNullable<ReportPage['ranks']>[number];
  i: number;
  palette: PagePalette;
  s: number;
}) {
  const cover = getCoverImageUrl(row.cover ?? undefined);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 12 * s }}>
      {row.showIndex && (
        <Text
          style={{
            width: 26 * s,
            fontSize: 20 * s,
            fontWeight: '800',
            color: i === 0 ? palette.accent : palette.faint,
          }}
        >
          {i + 1}
        </Text>
      )}
      {row.showCover && (
        <View
          style={{
            width: 44 * s,
            height: 44 * s,
            borderRadius: row.roundCover ? 22 * s : 8 * s,
            backgroundColor: palette.accentSoft,
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            marginRight: 10 * s,
          }}
        >
          {cover ? (
            <Image source={{ uri: cover }} style={{ width: '100%', height: '100%' }} />
          ) : (
            <Text style={{ color: palette.accent, fontWeight: '800', fontSize: 18 * s }}>
              {(row.title || '?').slice(0, 1)}
            </Text>
          )}
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: palette.text, fontWeight: '700', fontSize: 15 * s }}>
          {row.title}
        </Text>
        {!!row.subtitle && (
          <Text numberOfLines={1} style={{ color: palette.sub, fontSize: 12 * s, marginTop: 2 * s }}>
            {row.subtitle}
          </Text>
        )}
      </View>
      {!!row.right && (
        <Text style={{ color: palette.accent, fontSize: 12 * s, fontWeight: '600', marginLeft: 6 * s }}>
          {row.right}
        </Text>
      )}
    </View>
  );
}

function ReportPageView({
  page,
  index,
  total,
  width,
  height,
}: {
  page: ReportPage;
  index: number;
  total: number;
  width: number;
  height: number;
}) {
  const palette = paletteForPage(index);
  const s = width / 375;

  if (page.key === 'cover') {
    return (
      <View
        style={{
          width,
          height,
          backgroundColor: palette.bg,
          alignItems: 'center',
          justifyContent: 'center',
          paddingHorizontal: 24 * s,
          overflow: 'hidden',
        }}
      >
        <View
          style={{
            position: 'absolute',
            top: -height * 0.25,
            width: width * 1.2,
            height: width * 1.2,
            borderRadius: width * 0.6,
            backgroundColor: palette.glow,
            opacity: 0.55,
          }}
        />
        <Text style={{ color: palette.accent, fontWeight: '700', fontSize: 11 * s, letterSpacing: 4 * s, marginBottom: 24 * s }}>
          {page.kicker}
        </Text>
        <Text style={{ color: palette.text, fontWeight: '900', fontSize: 108 * s, lineHeight: 112 * s }}>
          {page.coverYear}
        </Text>
        <Text style={{ color: palette.sub, fontSize: 18 * s, marginTop: 18 * s }}>
          {page.coverSubtitle}
        </Text>
        <View style={{ width: 48 * s, height: 1, backgroundColor: palette.divider, marginTop: 28 * s }} />
        <Text style={{ color: palette.faint, fontSize: 10 * s, marginTop: 28 * s }}>{page.footnote}</Text>
      </View>
    );
  }

  const maxBar = page.bars ? Math.max(...page.bars.values, 1) : 1;
  const maxHBar = page.hbars ? Math.max(...page.hbars.map((v) => v.value), 1) : 1;
  const hbarPeak = page.hbars
    ? page.hbars.reduce((best, item, i) => (item.value > page.hbars![best].value ? i : best), 0)
    : -1;

  return (
    <View
      style={{
        width,
        height,
        backgroundColor: palette.bg,
        paddingTop: 72 * s,
        paddingHorizontal: 24 * s,
        paddingBottom: 44 * s,
        overflow: 'hidden',
      }}
    >
      <View
        style={{
          position: 'absolute',
          top: -width * 0.35,
          left: -width * 0.1,
          width: width * 1.2,
          height: width * 1.2,
          borderRadius: width * 0.6,
          backgroundColor: palette.glow,
          opacity: 0.45,
        }}
      />
      <Text style={{ color: palette.accent, fontWeight: '700', fontSize: 10 * s, letterSpacing: 2.5 * s }}>
        {page.kicker}
      </Text>
      <Text style={{ color: palette.text, fontWeight: '900', fontSize: 24 * s, lineHeight: 30 * s, marginTop: 8 * s }}>
        {page.title}
      </Text>
      {!!page.narrative && (
        <Text style={{ color: palette.sub, fontSize: 13 * s, lineHeight: 19 * s, marginTop: 6 * s }}>
          {page.narrative}
        </Text>
      )}

      {!!page.stats && (
        <View style={{ flexDirection: 'row', marginTop: 22 * s, gap: 8 * s }}>
          {page.stats.map((stat, i) => (
            <View
              key={i}
              style={{
                flex: 1,
                borderRadius: 14 * s,
                borderWidth: 1,
                borderColor: palette.divider,
                backgroundColor: palette.accentSoft,
                paddingVertical: 14 * s,
                alignItems: 'center',
              }}
            >
              <Text style={{ color: palette.text, fontWeight: '900', fontSize: 22 * s }}>{stat.value}</Text>
              <Text style={{ color: palette.sub, fontSize: 10 * s, marginTop: 4 * s }}>{stat.label}</Text>
            </View>
          ))}
        </View>
      )}

      {!!page.bars && (
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 180 * s, marginTop: 24 * s, gap: 3 * s }}>
          {page.bars.values.map((value, i) => {
            const h = Math.max(4, (value / maxBar) * 150 * s);
            const highlighted = i === page.bars!.highlightIndex;
            return (
              <View key={i} style={{ flex: 1, alignItems: 'center', justifyContent: 'flex-end' }}>
                <View
                  style={{
                    width: '100%',
                    maxWidth: 18 * s,
                    height: h,
                    borderRadius: 4 * s,
                    backgroundColor: highlighted ? palette.accent : palette.bar,
                    opacity: highlighted ? 1 : 0.3,
                  }}
                />
                <Text style={{ color: highlighted ? palette.accent : palette.faint, fontSize: 8 * s, marginTop: 4 * s }}>
                  {i % page.bars!.labelStep === 0 ? page.bars!.labels[i] : ''}
                </Text>
              </View>
            );
          })}
        </View>
      )}

      {!!page.hbars && (
        <View style={{ marginTop: 20 * s, gap: 14 * s }}>
          {page.hbars.map((row, i) => (
            <View key={i} style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Text style={{ width: 34 * s, color: palette.text, fontWeight: '600', fontSize: 13 * s }}>{row.label}</Text>
              <View style={{ flex: 1, height: 9 * s, borderRadius: 5 * s, backgroundColor: palette.accentSoft, overflow: 'hidden' }}>
                <View
                  style={{
                    width: `${Math.max(2, (row.value / maxHBar) * 100)}%`,
                    height: '100%',
                    borderRadius: 5 * s,
                    backgroundColor: i === hbarPeak ? palette.accent : palette.bar,
                    opacity: i === hbarPeak ? 1 : 0.45,
                  }}
                />
              </View>
              <Text style={{ width: 70 * s, textAlign: 'right', color: palette.sub, fontSize: 11 * s }}>{row.valueText}</Text>
            </View>
          ))}
        </View>
      )}

      {!!page.ranks && (
        <View style={{ marginTop: 10 * s }}>
          {page.ranks.map((row, i) => (
            <RankRow key={i} row={row} i={i} palette={palette} s={s} />
          ))}
        </View>
      )}

      {!!page.devices && page.devices.length > 0 && (
        <View style={{ marginTop: 18 * s }}>
          <Text style={{ color: palette.faint, fontSize: 10 * s, fontWeight: '700', letterSpacing: 1.5 * s }}>设备</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 * s, marginTop: 8 * s }}>
            {page.devices.map((d, i) => (
              <View key={i} style={{ borderRadius: 14 * s, backgroundColor: palette.accentSoft, paddingHorizontal: 10 * s, paddingVertical: 5 * s }}>
                <Text style={{ color: palette.sub, fontSize: 10 * s }}>
                  {d.name} · {d.value}
                </Text>
              </View>
            ))}
          </View>
        </View>
      )}

      {!!page.highlights && (
        <View style={{ marginTop: 16 * s, gap: 10 * s }}>
          {page.highlights.map((h, i) => (
            <View
              key={i}
              style={{
                borderRadius: 14 * s,
                borderWidth: 1,
                borderColor: palette.divider,
                backgroundColor: palette.accentSoft,
                padding: 14 * s,
              }}
            >
              <Text style={{ color: palette.accent, fontSize: 10 * s, fontWeight: '700', letterSpacing: 1.5 * s }}>{h.label}</Text>
              <Text style={{ color: palette.text, fontSize: 17 * s, fontWeight: '800', marginTop: 4 * s }} numberOfLines={1}>
                {h.title}
              </Text>
              <Text style={{ color: palette.sub, fontSize: 11 * s, marginTop: 4 * s }} numberOfLines={1}>
                {h.description}
              </Text>
            </View>
          ))}
        </View>
      )}

      {!!page.notes && (
        <View style={{ marginTop: 18 * s, gap: 10 * s }}>
          {page.notes.map((note, i) => (
            <View key={i} style={{ flexDirection: 'row' }}>
              <Text style={{ color: palette.accent, fontSize: 12 * s, marginRight: 6 * s }}>•</Text>
              <Text style={{ flex: 1, color: palette.sub, fontSize: 11 * s, lineHeight: 17 * s }}>{note}</Text>
            </View>
          ))}
        </View>
      )}

      {!!page.copyrightNotice && (
        <Text style={{ color: palette.faint, fontSize: 9 * s, marginTop: 16 * s, lineHeight: 14 * s }}>
          {page.copyrightNotice}
        </Text>
      )}

      {!!page.footnote && (
        <Text style={{ color: palette.faint, fontSize: 9 * s, marginTop: 'auto', paddingTop: 10 * s, lineHeight: 14 * s }}>
          {page.footnote}
        </Text>
      )}

      <Text style={{ position: 'absolute', bottom: 14 * s, right: 20 * s, color: palette.faint, fontSize: 9 * s }}>
        {index + 1} / {total}
      </Text>
    </View>
  );
}

export default function AnnualReportScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const scrollRef = useRef<ScrollView>(null);
  const pageRefs = useRef<(View | null)[]>([]);
  const longRef = useRef<View>(null);
  const [report, setReport] = useState<AnnualReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [saving, setSaving] = useState<'current' | 'long' | null>(null);
  const [longRendering, setLongRendering] = useState(false);
  const year = new Date().getFullYear();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      ensurePlayEventRecorder();
      const res = await getApiClient().getAnnualReport(year, {
        tzOffset: -new Date().getTimezoneOffset(),
        topLimit: 20,
      });
      if (!res.success || !res.data) {
        setError(res.error || res.message || '年度报告加载失败');
        return;
      }
      setReport(res.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : '年度报告加载失败');
    } finally {
      setLoading(false);
    }
  }, [year]);

  useEffect(() => {
    void load();
  }, [load]);

  const pages = useMemo(() => (report ? buildReportPages(report) : []), [report]);

  const onScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = e.nativeEvent.contentOffset.y;
      if (windowHeight > 0) {
        setIndex(Math.max(0, Math.min(pages.length - 1, Math.round(y / windowHeight))));
      }
    },
    [pages.length, windowHeight],
  );

  const persistCapture = useCallback(async (capture: () => Promise<string>, label: string) => {
    try {
      const { status } = await MediaLibrary.requestPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('需要相册权限', '请在系统设置中允许 BookDock 访问相册后重试。');
        return;
      }
      const uri = await capture();
      await MediaLibrary.saveToLibraryAsync(uri);
      Alert.alert('已保存', `${label}已保存到相册。`);
    } catch (e) {
      Alert.alert('保存失败', e instanceof Error ? e.message : '请稍后重试');
    }
  }, []);

  const saveCurrent = useCallback(() => {
    const target = pageRefs.current[index];
    if (!target) return;
    setSaving('current');
    void persistCapture(
      () => captureRef(target, { format: 'png', quality: 1, result: 'tmpfile' }),
      '当前页',
    ).finally(() => setSaving(null));
  }, [index, persistCapture]);

  const saveLong = useCallback(async () => {
    if (pages.length === 0) return;
    setSaving('long');
    setLongRendering(true);
    try {
      await new Promise((r) => setTimeout(r, 350));
      const node = longRef.current;
      if (!node) throw new Error('长图渲染失败');
      await persistCapture(
        () => captureRef(node, { format: 'png', quality: 1, result: 'tmpfile' }),
        '完整长图',
      );
    } catch (e) {
      Alert.alert('保存失败', e instanceof Error ? e.message : '请稍后重试');
    } finally {
      setLongRendering(false);
      setSaving(null);
    }
  }, [pages.length, persistCapture]);

  if (loading) {
    return (
      <View style={[styles.center, { backgroundColor: '#1b1430' }]}>
        <ActivityIndicator color="#f4b860" size="large" />
        <Text style={{ color: '#d9c9ff', marginTop: 12 }}>正在生成你的年度报告…</Text>
      </View>
    );
  }

  if (error || !report) {
    return (
      <View style={[styles.center, { backgroundColor: '#1b1430', paddingHorizontal: 24 }]}>
        <Text style={{ color: '#fff7ed', fontSize: 16, fontWeight: '600', textAlign: 'center' }}>
          {error || '年度报告不可用'}
        </Text>
        <View style={{ flexDirection: 'row', gap: 12, marginTop: 20 }}>
          <TouchableOpacity
            onPress={() => navigation.goBack()}
            style={{ borderRadius: 20, borderWidth: 1, borderColor: '#3a2f5c', paddingHorizontal: 18, paddingVertical: 9 }}
          >
            <Text style={{ color: '#d9c9ff' }}>返回</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => void load()}
            style={{ borderRadius: 20, backgroundColor: '#f4b860', paddingHorizontal: 18, paddingVertical: 9 }}
          >
            <Text style={{ color: '#1b1430', fontWeight: '700' }}>重试</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  const currentPalette = paletteForPage(index);
  const onDark = index === 0;

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <ScrollView
        ref={scrollRef}
        pagingEnabled
        showsVerticalScrollIndicator={false}
        onMomentumScrollEnd={onScrollEnd}
        style={{ flex: 1 }}
      >
        {pages.map((page, i) => (
          <View
            key={page.key}
            ref={(node) => {
              pageRefs.current[i] = node;
            }}
            collapsable={false}
            style={{ width: windowWidth, height: windowHeight }}
          >
            <ReportPageView
              page={page}
              index={i}
              total={pages.length}
              width={windowWidth}
              height={windowHeight}
            />
          </View>
        ))}
      </ScrollView>

      {/* 顶部悬浮栏 */}
      <View
        pointerEvents="box-none"
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: 0,
          paddingTop: insets.top + 6,
          paddingHorizontal: 14,
          paddingBottom: 10,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          backgroundColor: onDark ? 'rgba(18,12,34,0.55)' : 'rgba(255,255,255,0.5)',
        }}
      >
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 6, paddingRight: 8 }}
        >
          <Ionicons name="chevron-back" size={22} color={onDark ? '#fff7ed' : currentPalette.text} />
          <Text style={{ color: onDark ? '#fff7ed' : currentPalette.text, fontSize: 14 }}>返回</Text>
        </TouchableOpacity>
        <Text style={{ color: onDark ? '#fff7ed' : currentPalette.text, fontWeight: '700', fontSize: 14 }}>
          {report.year} · {index + 1}/{pages.length}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <TouchableOpacity
            onPress={saveCurrent}
            disabled={!!saving}
            style={{
              borderRadius: 16,
              borderWidth: 1,
              borderColor: onDark ? '#3a2f5c' : currentPalette.divider,
              paddingHorizontal: 10,
              paddingVertical: 6,
            }}
          >
            <Text style={{ color: onDark ? '#fff7ed' : currentPalette.text, fontSize: 11 }}>
              {saving === 'current' ? '保存中…' : '保存当前页'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => void saveLong()}
            disabled={!!saving}
            style={{
              borderRadius: 16,
              paddingHorizontal: 10,
              paddingVertical: 6,
              backgroundColor: onDark ? '#f4b860' : currentPalette.accent,
            }}
          >
            <Text style={{ color: onDark ? '#1b1430' : currentPalette.dark, fontSize: 11, fontWeight: '700' }}>
              {saving === 'long' ? '生成中…' : '保存长图'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* 离屏长图渲染容器（仅导出时挂载） */}
      {longRendering && (
        <View
          ref={longRef}
          collapsable={false}
          style={{ position: 'absolute', left: -10000, top: 0, width: LONG_W }}
        >
          {pages.map((page, i) => (
            <ReportPageView
              key={`long-${page.key}`}
              page={page}
              index={i}
              total={pages.length}
              width={LONG_W}
              height={LONG_H}
            />
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
