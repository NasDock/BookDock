import React from 'react';
import { Modal, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { UpdateInfo } from '../hooks/useCheckUpdate';
import { useThemeColors } from '../utils/theme';
import { MarkdownText } from './MarkdownText';

interface UpdateModalProps {
  visible: boolean;
  isUpdating: boolean;
  updateInfo: UpdateInfo | null;
  onUpdate: () => void;
  onClose: () => void;
}

/**
 * 更新弹窗：只由首页标题栏的更新按钮触发，不再自动弹出。
 * - Android: 立即更新（系统下载管理器）
 * - iOS: 仅提示，按钮为「前往 App Store」
 */
export const UpdateModal = ({
  visible,
  isUpdating,
  updateInfo,
  onUpdate,
  onClose,
}: UpdateModalProps) => {
  const colors = useThemeColors('light');

  const isIOS = Platform.OS === 'ios';
  const canInstallInApp = updateInfo?.canInstallInApp ?? false;
  const actionLabel = canInstallInApp ? (isUpdating ? '准备中...' : '立即更新') : '前往 App Store';
  const hint = isIOS
    ? 'iOS 版本请在 App Store 更新，点击下方按钮前往。'
    : canInstallInApp
      ? ''
      : '当前平台请在应用商店更新。';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
    >
      <View style={styles.backdropCenter}>
        <View style={[styles.card, { backgroundColor: colors.surface }]}>
          {updateInfo ? (
            <>
              <Text style={[styles.title, { color: colors.text }]}>
                发现新版本 {updateInfo.version}
              </Text>

              {hint ? (
                <Text style={[styles.descText, { color: colors.textSecondary }]}>{hint}</Text>
              ) : null}

              <ScrollView style={styles.scrollView}>
                <MarkdownText
                  text={updateInfo.body}
                  color={colors.text}
                  secondaryColor={colors.textSecondary}
                />
              </ScrollView>

              <View style={styles.buttonContainer}>
                <TouchableOpacity
                  style={[styles.ignoreBtn, { backgroundColor: colors.background }]}
                  onPress={onClose}
                >
                  <Text style={[styles.ignoreBtnText, { color: colors.text }]}>稍后</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.updateBtn,
                    { backgroundColor: colors.primary, opacity: isUpdating ? 0.7 : 1 },
                  ]}
                  onPress={onUpdate}
                  disabled={isUpdating}
                >
                  <Text style={[styles.updateBtnText, { color: colors.background }]}>
                    {actionLabel}
                  </Text>
                </TouchableOpacity>
              </View>
            </>
          ) : null}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdropCenter: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  card: {
    width: '80%',
    maxHeight: '70%',
    backgroundColor: 'white',
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    elevation: 8,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
  },
  title: {
    fontSize: 18,
    fontWeight: '600',
    marginBottom: 20,
    textAlign: 'center',
  },
  descText: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    marginBottom: 16,
  },
  scrollView: {
    width: '100%',
    marginBottom: 20,
  },
  buttonContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    width: '100%',
    gap: 10,
  },
  ignoreBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
  },
  ignoreBtnText: {
    color: '#666',
    fontSize: 14,
    fontWeight: '600',
  },
  updateBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
  },
  updateBtnText: {
    color: 'white',
    fontSize: 14,
    fontWeight: '600',
  },
});
