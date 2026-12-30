"""Microsoft Edge TTS provider.

Uses the public edge-tts library (no authentication required).
Reference: https://github.com/rany2/edge-tts
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Optional

from .base import TTSProvider, VoiceInfo, ProviderError

logger = logging.getLogger("tts.edge")


# A curated subset of Edge voices. The real list is fetched dynamically
# via `edge_tts.list_voices()` so this is just a sensible default
# filter for languages commonly used in BookDock.
DEFAULT_VOICE_LANGUAGES = {"en", "zh", "ja", "ko", "es", "fr", "de", "ru", "it"}

# 在线音色列表拉取超时（秒）。微软 voices/list 端点在部分网络环境会
# 长时间无响应或被 403/429 拒绝，超时后直接回退到内置中文音色表。
VOICE_LIST_FETCH_TIMEOUT = 8.0
# 成功拉取的缓存时长（秒）；失败回退的内置表缓存较短，便于稍后重试在线列表。
VOICE_CACHE_TTL = 6 * 3600
VOICE_FALLBACK_TTL = 300

# 内置中文音色回退表（与 server 端 EDGE_FALLBACK_VOICES 保持一致）。
# (ShortName, Locale, Gender)
_FALLBACK_ZH_VOICES: list[tuple[str, str, str]] = [
    ("zh-CN-XiaoxiaoNeural", "zh-CN", "female"),
    ("zh-CN-XiaoyiNeural", "zh-CN", "female"),
    ("zh-CN-YunjianNeural", "zh-CN", "male"),
    ("zh-CN-YunxiNeural", "zh-CN", "male"),
    ("zh-CN-YunxiaNeural", "zh-CN", "male"),
    ("zh-CN-YunyangNeural", "zh-CN", "male"),
    ("zh-CN-XiaochenNeural", "zh-CN", "female"),
    ("zh-CN-XiaohanNeural", "zh-CN", "female"),
    ("zh-CN-XiaomengNeural", "zh-CN", "female"),
    ("zh-CN-XiaomoNeural", "zh-CN", "female"),
    ("zh-CN-XiaoqiuNeural", "zh-CN", "female"),
    ("zh-CN-XiaoruiNeural", "zh-CN", "female"),
    ("zh-CN-XiaoshuangNeural", "zh-CN", "female"),
    ("zh-CN-XiaoyanNeural", "zh-CN", "female"),
    ("zh-CN-XiaoyouNeural", "zh-CN", "female"),
    ("zh-CN-XiaozhenNeural", "zh-CN", "female"),
    ("zh-CN-YunfengNeural", "zh-CN", "male"),
    ("zh-CN-YunhaoNeural", "zh-CN", "male"),
    ("zh-CN-YunyeNeural", "zh-CN", "male"),
    ("zh-CN-YunzeNeural", "zh-CN", "male"),
    ("zh-CN-XiaobeiNeural", "zh-CN", "female"),
    ("zh-CN-XiaoniNeural", "zh-CN", "female"),
    ("zh-HK-HiuGaaiNeural", "zh-HK", "female"),
    ("zh-HK-HiuMaanNeural", "zh-HK", "female"),
    ("zh-HK-WanLungNeural", "zh-HK", "male"),
    ("zh-TW-HsiaoChenNeural", "zh-TW", "female"),
    ("zh-TW-HsiaoYuNeural", "zh-TW", "female"),
    ("zh-TW-YunJheNeural", "zh-TW", "male"),
]


# ─── Friendly display names for Chinese Edge voices ─────────────────────
# Map from ShortName suffix (e.g. "XiaoxiaoNeural" from "zh-CN-XiaoxiaoNeural")
# to a short Chinese display name. Used to replace the verbose
# "Microsoft Server Speech Text to Speech Voice (zh-CN, XiaoxiaoNeural)"
# default friendly name with a cleaner "晓晓·陆" style label.
# The `id` returned to the client remains the ShortName (unchanged), so
# synthesize calls still work without any client-side remapping.
_ZH_VOICE_NAME_MAP: dict[str, str] = {
    "XiaoxiaoNeural": "晓晓",
    "XiaoyiNeural": "晓伊",
    "YunjianNeural": "云健",
    "YunxiNeural": "云希",
    "YunxiaNeural": "云夏",
    "YunyangNeural": "云扬",
    "XiaochenNeural": "晓辰",
    "XiaohanNeural": "晓涵",
    "XiaomengNeural": "晓梦",
    "XiaomoNeural": "晓墨",
    "XiaoqiuNeural": "晓秋",
    "XiaoruiNeural": "晓睿",
    "XiaoshuangNeural": "晓双",
    "XiaoyanNeural": "晓颜",
    "XiaoyouNeural": "晓悠",
    "XiaozhenNeural": "晓甄",
    "YunfengNeural": "云枫",
    "YunhaoNeural": "云浩",
    "YunyeNeural": "云野",
    "YunzeNeural": "云泽",
    "HiuMaanNeural": "晓曼",
    "WanLungNeural": "云龙",
    "HsiaoChenNeural": "晓臻",
    "HsiaoYuNeural": "晓雨",
    "YunJheNeural": "云哲",
    # Voices added later by Microsoft — only present in newer edge_tts
    # builds. Region tag still comes from the voice's Locale.
    "HiuGaaiNeural": "晓佳",   # zh-HK Cantonese
    "XiaobeiNeural": "晓北",   # zh-CN-liaoning Northeastern Mandarin
    "XiaoniNeural": "晓妮",    # zh-CN-shaanxi Zhongyuan Mandarin (Shaanxi)
}


def _region_tag(locale: str) -> str:
    """Map a BCP-47 locale to a short region tag for Chinese locales.

    Returns "陆" for Simplified Chinese (mainland), "港" for Hong Kong,
    "台" for Taiwan. Empty string for any other locale (so the
    display name stays clean for non-zh voices).
    """
    loc = (locale or "").lower()
    if not loc.startswith("zh"):
        return ""
    if loc.startswith("zh-hk") or "hant-hk" in loc:
        return "港"
    if loc.startswith("zh-tw") or "hant-tw" in loc:
        return "台"
    # All other zh-* locales (zh-CN, zh-Hans, zh-Hant-CN, etc.) are
    # treated as mainland Mandarin.
    return "陆"


def _friendly_zh_voice_name(short_name: str, locale: str) -> Optional[str]:
    """Build a friendly "晓晓·陆" style name for a Chinese Edge voice.

    Returns None if the voice isn't in our translation table — callers
    should fall back to the verbose default FriendlyName in that case.
    """
    # ShortName is "zh-CN-XiaoxiaoNeural" or similar. Extract the part
    # after the last "-" (e.g. "XiaoxiaoNeural").
    voice_id = short_name.rsplit("-", 1)[-1] if short_name else ""
    chinese_name = _ZH_VOICE_NAME_MAP.get(voice_id)
    if not chinese_name:
        return None
    tag = _region_tag(locale)
    return f"{chinese_name}·{tag}" if tag else chinese_name


# rate / pitch / volume must be strings in edge-tts.
# Convert a multiplier (0.5–2.0) to edge-tts percent string e.g. "+10%" / "-25%"
def _to_rate_str(rate: float) -> str:
    pct = int(round((rate - 1.0) * 100))
    return f"{'+' if pct >= 0 else ''}{pct}%"


def _to_pitch_str(pitch: float) -> str:
    hz = int(round((pitch - 1.0) * 50))  # ±50Hz around default
    return f"{'+' if hz >= 0 else ''}{hz}Hz"


def _to_volume_str(volume: float) -> str:
    pct = int(round((volume - 1.0) * 100))
    return f"{'+' if pct >= 0 else ''}{pct}%"


class EdgeTTSProvider(TTSProvider):
    """Edge TTS (Microsoft) provider. Free, no API key needed."""

    name = "edge"
    enabled = True

    # Cached voice list, populated on first list_voices() call.
    _voice_cache: Optional[list[VoiceInfo]] = None
    _voice_cache_at: float = 0.0
    _voice_from_fallback: bool = False
    _voice_lock = asyncio.Lock()

    @staticmethod
    def _parse_live_voices(raw: list[dict]) -> list[VoiceInfo]:
        parsed: list[VoiceInfo] = []
        for v in raw:
            short = v.get("ShortName", "")
            locale = v.get("Locale", "")
            gender = (v.get("Gender") or "Neutral").lower()
            # Only show Chinese-region voices (mainland / HK / TW). Other
            # locales (en, ja, ko, ...) are hidden to keep the picker
            # focused on BookDock's primary language.
            if not locale.lower().startswith("zh"):
                continue
            # Replace the verbose default FriendlyName with a short
            # "晓晓·陆" style name for Chinese voices we recognise. The
            # voice `id` (ShortName) is left unchanged so clients can
            # still pass it to /synthesize directly.
            friendly = _friendly_zh_voice_name(short, locale)
            if not friendly:
                friendly = v.get("FriendlyName", short)
            parsed.append(
                VoiceInfo(
                    id=short,
                    name=friendly,
                    language=locale,
                    gender=gender,
                    description=f"Microsoft Edge TTS — {locale}",
                )
            )
        # 大陆普通话排在最前，港/台靠后，便于用户选择。
        parsed.sort(key=lambda v: 0 if v.language.lower().startswith("zh-cn") else 1)
        return parsed

    @classmethod
    def _fallback_voices(cls) -> list[VoiceInfo]:
        voices: list[VoiceInfo] = []
        for short, locale, gender in _FALLBACK_ZH_VOICES:
            friendly = _friendly_zh_voice_name(short, locale) or short
            voices.append(
                VoiceInfo(
                    id=short,
                    name=friendly,
                    language=locale,
                    gender=gender,
                    description=f"Microsoft Edge TTS — {locale}",
                )
            )
        return voices

    async def _load_voices(self) -> list[VoiceInfo]:
        now = time.monotonic()
        ttl = VOICE_FALLBACK_TTL if self._voice_from_fallback else VOICE_CACHE_TTL
        if self._voice_cache is not None and now - self._voice_cache_at < ttl:
            return self._voice_cache

        async with self._voice_lock:
            now = time.monotonic()
            ttl = VOICE_FALLBACK_TTL if self._voice_from_fallback else VOICE_CACHE_TTL
            if self._voice_cache is not None and now - self._voice_cache_at < ttl:
                return self._voice_cache

            try:
                import edge_tts
            except ImportError as exc:
                raise ProviderError(
                    "edge-tts package not installed", status_code=500, provider=self.name
                ) from exc

            try:
                raw = await asyncio.wait_for(
                    edge_tts.list_voices(), timeout=VOICE_LIST_FETCH_TIMEOUT
                )
                parsed = self._parse_live_voices(raw)
                if not parsed:
                    raise ValueError("live Edge voice list is empty")
                self._voice_cache = parsed
                self._voice_from_fallback = False
                logger.info("Loaded %d Edge voices from Microsoft", len(parsed))
            except Exception as exc:
                # 微软音色列表接口在部分网络环境会超时 / 403 / 返回空；
                # 此时回退到内置中文音色表，保证前端音色选择可用。
                logger.warning(
                    "Failed to list Edge voices (%s: %s); falling back to built-in list",
                    type(exc).__name__,
                    exc,
                )
                self._voice_cache = self._fallback_voices()
                self._voice_from_fallback = True
            self._voice_cache_at = time.monotonic()
            return self._voice_cache

    async def list_voices(self, language: Optional[str] = None) -> list[VoiceInfo]:
        """Return all Edge voices (optionally filtered by language prefix)."""
        voices = await self._load_voices()
        if language:
            lang = language.lower()
            return [v for v in voices if v.language.lower().startswith(lang)]
        return list(voices)

    async def synthesize(
        self,
        text: str,
        voice: str,
        *,
        rate: float = 1.0,
        pitch: float = 1.0,
        volume: float = 1.0,
        audio_format: str = "mp3",
    ) -> bytes:
        chunks: list[bytes] = []
        async for data in self.synthesize_stream(
            text, voice, rate=rate, pitch=pitch, volume=volume, audio_format=audio_format
        ):
            chunks.append(data)
        if not chunks:
            raise ProviderError(
                "Edge TTS returned no audio", status_code=502, provider=self.name
            )
        return b"".join(chunks)

    async def synthesize_stream(
        self,
        text: str,
        voice: str,
        *,
        rate: float = 1.0,
        pitch: float = 1.0,
        volume: float = 1.0,
        audio_format: str = "mp3",
    ):
        """Yield MP3 bytes as soon as Edge TTS sends them.

        edge-tts only outputs mp3. Audio chunks are yielded incrementally so
        upper layers (e.g. the PCM WebSocket stream) can start playback before
        the whole paragraph has been synthesized.
        """
        if not text or not text.strip():
            raise ProviderError("text is empty", status_code=400, provider=self.name)

        try:
            import edge_tts
        except ImportError as exc:
            raise ProviderError(
                "edge-tts package not installed", status_code=500, provider=self.name
            ) from exc

        communicate = edge_tts.Communicate(
            text,
            voice=voice,
            rate=_to_rate_str(rate),
            pitch=_to_pitch_str(pitch),
            volume=_to_volume_str(volume),
        )

        received = False
        try:
            async for chunk in communicate.stream():
                if chunk["type"] == "audio":
                    data = chunk["data"]
                    if data:
                        received = True
                        yield data
        except Exception as exc:
            raise ProviderError(
                f"Edge TTS synthesis failed: {exc}", status_code=502, provider=self.name
            ) from exc

        if not received:
            raise ProviderError(
                "Edge TTS returned no audio", status_code=502, provider=self.name
            )
