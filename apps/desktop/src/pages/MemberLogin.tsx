import {
  ArrowLeft,
  Loader2,
  Monitor,
  RefreshCw,
  Smartphone,
  Sparkles,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import React, { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  consumeScanLoginSession,
  createScanLoginSession,
  getScanLoginSession,
  plusLogin,
  plusSendCode,
  reportScanLoginResult,
  reportScanLoginResultViaSocket,
  subscribeScanLoginSession,
  type ScanLoginSession,
  type ScanLoginSessionStatus,
} from "../services/plus";
import { useAuthStore } from "../stores/authStore";
import { applyDesktopScanLoginResult, buildScanLoginQrValue } from "../utils/scanLogin";

export default function MemberLogin() {
  const navigate = useNavigate();
  const location = useLocation();
  const { setPlusAuth } = useAuthStore();

  // Form state
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [countdown, setCountdown] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);

  // Scan login state
  const [scanSession, setScanSession] = useState<ScanLoginSession | null>(null);
  const [scanStatus, setScanStatus] = useState<ScanLoginSessionStatus | null>(
    null,
  );
  const [scanBusy, setScanBusy] = useState(false);

  // Countdown timer
  useEffect(() => {
    let timer: ReturnType<typeof setInterval>;
    if (countdown > 0) {
      timer = setInterval(() => setCountdown((p) => p - 1), 1000);
    }
    return () => clearInterval(timer);
  }, [countdown]);

  // Create scan login session
  const createTargetSession = useCallback(async () => {
    try {
      const res = await createScanLoginSession({
        role: "target",
        deviceKind: "desktop",
      });
      if (res.data) {
        setScanSession(res.data);
      }
    } catch (err) {
      console.error("Failed to create scan session", err);
      setError("创建扫码会话失败");
    }
  }, []);

  useEffect(() => {
    createTargetSession();
  }, [createTargetSession]);

  // Subscribe to scan session updates
  useEffect(() => {
    if (!scanSession) return;

    // Initial status fetch
    getScanLoginSession(scanSession.sessionId, scanSession.secret).catch(
      console.error,
    );

    const unsubscribe = subscribeScanLoginSession(
      scanSession.sessionId,
      scanSession.secret,
      (status) => setScanStatus(status),
    );

    return () => unsubscribe();
  }, [scanSession]);

  // Handle confirmed scan login
  useEffect(() => {
    if (!scanSession || scanStatus?.status !== "confirmed") return;
    if (!agreed) {
      setError("请先阅读并同意《隐私政策》和《用户协议》");
      return;
    }

    const consumeConfirmedScan = async () => {
      try {
        setScanBusy(true);
        const res = await consumeScanLoginSession(scanSession.sessionId, {
          secret: scanSession.secret,
        });

        try {
          if (!res.data) throw new Error("No data returned");
          await applyDesktopScanLoginResult(res.data);
          if (res.data.plusAuth) {
            setPlusAuth(res.data.plusAuth.token, res.data.plusAuth.userId);
          }
        } catch (applyErr: any) {
          await reportScanLoginResult(scanSession.sessionId, {
            secret: scanSession.secret,
            success: false,
            error: applyErr.message,
          }).catch(console.error);
          reportScanLoginResultViaSocket(
            scanSession.sessionId,
            scanSession.secret,
            false,
            applyErr.message,
          );
          throw applyErr;
        }

        await reportScanLoginResult(scanSession.sessionId, {
          secret: scanSession.secret,
          success: true,
        }).catch(console.error);
        reportScanLoginResultViaSocket(
          scanSession.sessionId,
          scanSession.secret,
          true,
        );

        navigate("/", { replace: true });
      } catch (err: any) {
        console.error(err);
        setError(err.message || "扫码登录失败");
        createTargetSession();
      } finally {
        setScanBusy(false);
      }
    };

    consumeConfirmedScan();
  }, [
    scanSession?.sessionId,
    scanStatus?.status,
    agreed,
    navigate,
    setPlusAuth,
    createTargetSession,
  ]);

  // Send verification code
  const handleSendCode = useCallback(async () => {
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      setError("请输入正确的手机号");
      return;
    }

    setIsSending(true);
    setError(null);

    try {
      const res = await plusSendCode({ phone });
      if (res.code === 200 || res.code === 201) {
        setCountdown(60);
      } else {
        setError(res.message || "发送失败");
      }
    } catch {
      setError("网络错误，请重试");
    } finally {
      setIsSending(false);
    }
  }, [phone]);

  // Login
  const handleLogin = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!agreed) {
        setError("请先阅读并同意《隐私政策》和《用户协议》");
        return;
      }
      if (!code || code.length !== 6) {
        setError("请输入6位验证码");
        return;
      }

      setIsLoading(true);
      setError(null);

      try {
        const res = await plusLogin({ phone, code });
        setIsLoading(false);
        console.log("Login response:", res);

        if (res.code === 200 || res.code === 201) {
          const { token, userId } = res.data!;
          localStorage.setItem("bookdock_plus_token", token);
          localStorage.setItem("bookdock_plus_user_id", JSON.stringify(userId));
          localStorage.setItem(
            "bookdock_plus_user",
            JSON.stringify({ id: userId }),
          );
          setPlusAuth(token, userId);
          const from = (location.state as any)?.from;
          const returnTo =
            typeof from === "string" ? from : from?.pathname || "/membership";
          navigate(returnTo, { replace: true });
        } else {
          setError(res.message || "登录失败");
        }
      } catch (err: any) {
        setIsLoading(false);
        setError(err.message || "登录失败，请检查验证码");
      }
    },
    [phone, code, agreed, navigate, setPlusAuth],
  );

  const qrValue = scanSession
    ? buildScanLoginQrValue(scanSession, "desktop")
    : "";

  return (
    <div data-tauri-drag-region className="min-h-screen bg-gradient-to-br from-amber-50 via-white to-orange-50 dark:from-gray-900 dark:via-gray-800 dark:to-gray-900 flex items-center justify-center p-4">
      {/* Background decoration */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-40 -right-40 w-80 h-80 bg-amber-200 dark:bg-amber-900/20 rounded-full blur-3xl opacity-50" />
        <div className="absolute -bottom-40 -left-40 w-80 h-80 bg-orange-200 dark:bg-orange-900/20 rounded-full blur-3xl opacity-50" />
      </div>

      <div className="w-full max-w-4xl relative">
        {/* Logo */}
        <div className="text-center mb-6">
          <img
            src="/logo.png"
            alt="BookDock"
            className="w-16 h-16 object-contain mb-3 mx-auto"
          />
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
            用户登录
          </h1>
          <p className="text-gray-500 dark:text-gray-400 mt-1">
            BookDock 书仓会员
          </p>
        </div>

        {/* Main Card - Two columns like AudioDock */}
        <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl overflow-hidden">
          <div className="grid md:grid-cols-2">
            {/* Left: Scan Login */}
            <div className="p-8 bg-gray-50 dark:bg-gray-700/30 flex flex-col items-center justify-center border-b md:border-b-0 md:border-r border-gray-200 dark:border-gray-700">
              {scanStatus?.status === "waiting_confirm" ? (
                <div className="text-center py-8">
                  <div className="w-16 h-16 bg-amber-100 dark:bg-amber-900/30 rounded-full flex items-center justify-center mx-auto mb-4">
                    <Smartphone className="w-8 h-8 text-amber-500" />
                  </div>
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">
                    等待确认
                  </h3>
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    手机已扫码，请在手机上确认登录
                  </p>
                </div>
              ) : (
                <>
                  <div className="bg-white dark:bg-gray-800 p-4 rounded-xl shadow-sm mb-4">
                    {qrValue ? (
                      <QRCodeSVG
                        value={qrValue}
                        size={180}
                        level="M"
                        bgColor="#FFFFFF"
                        fgColor="#111827"
                      />
                    ) : (
                      <div className="w-[180px] h-[180px] bg-gray-200 dark:bg-gray-700 rounded-lg flex items-center justify-center">
                        <Loader2 className="w-8 h-8 text-gray-400 animate-spin" />
                      </div>
                    )}
                  </div>
                  <p className="text-sm text-gray-500 dark:text-gray-400 text-center mb-3">
                    打开 BookDock App 扫一扫
                  </p>
                  <button
                    type="button"
                    onClick={createTargetSession}
                    disabled={scanBusy}
                    className="flex items-center gap-2 text-sm text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300 transition-colors"
                  >
                    <RefreshCw
                      className={`w-4 h-4 ${scanBusy ? "animate-spin" : ""}`}
                    />
                    刷新二维码
                  </button>
                </>
              )}
            </div>

            {/* Right: Phone Login Form */}
            <div className="p-8">
              <div className="flex items-center gap-2 mb-6">
                <Monitor className="w-5 h-5 text-gray-600 dark:text-gray-400" />
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                  手机号登录
                </h2>
              </div>

              <form onSubmit={handleLogin} className="space-y-4">
                {/* Phone */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    手机号
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="请输入手机号"
                      maxLength={11}
                      className="flex-1 px-4 py-2.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-transparent transition-shadow"
                    />
                    <button
                      type="button"
                      onClick={handleSendCode}
                      disabled={countdown > 0 || isSending}
                      className="px-4 py-2.5 rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 text-sm font-medium hover:bg-gray-200 dark:hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
                    >
                      {countdown > 0
                        ? `${countdown}s`
                        : isSending
                          ? "发送中..."
                          : "获取验证码"}
                    </button>
                  </div>
                </div>

                {/* Code */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    验证码
                  </label>
                  <input
                    type="text"
                    value={code}
                    onChange={(e) =>
                      setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    placeholder="请输入6位验证码"
                    maxLength={6}
                    className="w-full px-4 py-2.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-transparent transition-shadow text-center tracking-widest text-lg"
                  />
                </div>

                {/* Agreement */}
                <label className="flex items-start gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={agreed}
                    onChange={(e) => {
                      setAgreed(e.target.checked);
                      if (e.target.checked) setError(null);
                    }}
                    className="mt-0.5 w-4 h-4 shrink-0 rounded border-gray-300 dark:border-gray-600 accent-amber-500 cursor-pointer"
                  />
                  <span className="text-xs text-gray-500 dark:text-gray-400 leading-5">
                    我已阅读并同意
                    <a
                      href="https://www.audiodock.cn/docs/privacy-policy/"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300 mx-1"
                    >
                      《隐私政策》
                    </a>
                    和
                    <a
                      href="https://www.audiodock.cn/docs/user-agreement/"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300 mx-1"
                    >
                      《用户协议》
                    </a>
                  </span>
                </label>

                {error && (
                  <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                    <p className="text-sm text-red-600 dark:text-red-400">
                      {error}
                    </p>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full py-3 rounded-lg text-white font-medium transition-all hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    background: "linear-gradient(135deg, #f59e0b, #ea580c)",
                  }}
                >
                  {isLoading ? (
                    <span className="flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      登录中...
                    </span>
                  ) : (
                    <span className="flex items-center justify-center gap-2">
                      <Sparkles className="w-4 h-4" />
                      登录 / 注册
                    </span>
                  )}
                </button>
              </form>
            </div>
          </div>
        </div>

        {/* Footer links */}
        <div className="mt-6 flex items-center justify-center gap-6 text-sm">
          <button
            type="button"
            onClick={() => navigate("/login")}
            className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 flex items-center gap-1 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            返回账户登录
          </button>
        </div>
      </div>
    </div>
  );
}
