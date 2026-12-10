#!/bin/bash
#
# 为模拟器构建生成 AlipaySDK.framework stub。
#
# 背景：@uiw/react-native-alipay 自带的 AlipaySDK 15.8.11 只有
# armv7 / x86_64(模拟器) / arm64(真机) 切片；iOS 26+ 模拟器运行时不再提供 x86_64，
# 导致模拟器构建无法链接该静态库。工程此前用 EXCLUDED_ARCHS[sdk=iphonesimulator*]=arm64
# 规避（模拟器走 Rosetta x86_64），在仅支持 arm64 的 iOS 27 模拟器下彻底不可用。
#
# 本脚本编译一个 arm64(+x86_64)-simulator 的空实现 AlipaySDK 类，
# 生成完整的 stub framework（Headers 拷贝自原厂框架）：
#   - 真机构建：FRAMEWORK_SEARCH_PATHS 命中原厂框架，行为不变；
#   - 模拟器构建：Podfile post_install 把 stub 目录置于搜索路径首位，
#     链接 stub，支付宝调用以错误回调返回，应用可正常运行调试。
#
# 由 Podfile 的 post_install 钩子调用（node_modules 每次重装后需重新生成，幂等）。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PKG_DIR="$(cd "$SCRIPT_DIR/../../node_modules/@uiw/react-native-alipay" 2>/dev/null && pwd || true)"
REAL_FRAMEWORK="${PKG_DIR}/ios/AlipaySDK.framework"
STUB_FRAMEWORK="${SCRIPT_DIR}/AlipaySDK-Simulator/AlipaySDK.framework"
STUB_SRC="${SCRIPT_DIR}/AlipaySDKSimulatorStub.m"

if [[ -z "${PKG_DIR}" || ! -f "${REAL_FRAMEWORK}/AlipaySDK" ]]; then
  echo "[alipay-sim-stub] 未找到 AlipaySDK.framework（@uiw/react-native-alipay 未安装？），跳过"
  exit 0
fi

SDKROOT="$(xcrun --sdk iphonesimulator --show-sdk-path)"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT

xcrun clang -target arm64-apple-ios15.0-simulator -isysroot "${SDKROOT}" -fobjc-arc \
  -c "${STUB_SRC}" -o "${WORK_DIR}/stub-arm64.o"
xcrun clang -target x86_64-apple-ios15.0-simulator -isysroot "${SDKROOT}" -fobjc-arc \
  -c "${STUB_SRC}" -o "${WORK_DIR}/stub-x86_64.o"
lipo -create "${WORK_DIR}/stub-arm64.o" "${WORK_DIR}/stub-x86_64.o" -output "${WORK_DIR}/AlipaySDK"

rm -rf "${STUB_FRAMEWORK}"
mkdir -p "${STUB_FRAMEWORK}/Headers"
cp "${WORK_DIR}/AlipaySDK" "${STUB_FRAMEWORK}/AlipaySDK"
cp "${REAL_FRAMEWORK}/Headers/"*.h "${STUB_FRAMEWORK}/Headers/"

echo "[alipay-sim-stub] 已生成 ${STUB_FRAMEWORK}"
