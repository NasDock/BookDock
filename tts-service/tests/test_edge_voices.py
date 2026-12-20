"""Edge TTS 音色列表解析、缓存与回退单元测试。

跑法（在 tts-service 目录）：
    .venv/bin/python -m unittest discover -s tests -v
"""
import asyncio
import sys
import time
import types
import unittest
from unittest import mock

from app.providers import edge_tts as edge
from app.providers.base import ProviderError

LIVE_RAW = [
    {
        "ShortName": "zh-HK-WanLungNeural",
        "Locale": "zh-HK",
        "Gender": "Male",
        "FriendlyName": "Microsoft Server Speech Text to Speech Voice (zh-HK, WanLungNeural)",
    },
    {
        "ShortName": "en-US-AriaNeural",
        "Locale": "en-US",
        "Gender": "Female",
        "FriendlyName": "Microsoft Server Speech Text to Speech Voice (en-US, AriaNeural)",
    },
    {
        "ShortName": "zh-CN-YunyangNeural",
        "Locale": "zh-CN",
        "Gender": "Male",
        "FriendlyName": "Microsoft Server Speech Text to Speech Voice (zh-CN, YunyangNeural)",
    },
    {
        "ShortName": "zh-TW-HsiaoYuNeural",
        "Locale": "zh-TW",
        "Gender": "Female",
        "FriendlyName": "Microsoft Server Speech Text to Speech Voice (zh-TW, HsiaoYuNeural)",
    },
    {
        "ShortName": "zh-CN-ExperimentalNeural",
        "Locale": "zh-CN",
        "Gender": None,
        "FriendlyName": "Experimental Verbose Name",
    },
]


class ParseAndNameTests(unittest.TestCase):
    def test_parse_live_voices_filters_non_zh_and_sorts_mainland_first(self):
        voices = edge.EdgeTTSProvider._parse_live_voices(LIVE_RAW)

        self.assertEqual(
            [v.id for v in voices],
            [
                "zh-CN-YunyangNeural",
                "zh-CN-ExperimentalNeural",
                "zh-HK-WanLungNeural",
                "zh-TW-HsiaoYuNeural",
            ],
        )
        # 已收录音色使用短中文名，地区后缀跟随 Locale
        self.assertEqual(voices[0].name, "云扬·陆")
        self.assertEqual(voices[2].name, "云龙·港")
        self.assertEqual(voices[3].name, "晓雨·台")
        # 未收录音色保留 FriendlyName 兜底，性别缺失归一化为 neutral
        self.assertEqual(voices[1].name, "Experimental Verbose Name")
        self.assertEqual(voices[1].gender, "neutral")
        self.assertEqual(voices[0].description, "Microsoft Edge TTS — zh-CN")

    def test_parse_live_voices_returns_empty_when_no_chinese_voices(self):
        self.assertEqual(
            edge.EdgeTTSProvider._parse_live_voices(
                [{"ShortName": "en-US-AriaNeural", "Locale": "en-US", "Gender": "Female"}]
            ),
            [],
        )

    def test_fallback_voices_cover_mainland_hk_tw(self):
        voices = edge.EdgeTTSProvider._fallback_voices()

        self.assertEqual(len(voices), 28)
        self.assertEqual(len({v.id for v in voices}), 28)
        self.assertEqual(voices[0].id, "zh-CN-XiaoxiaoNeural")
        self.assertEqual(voices[0].name, "晓晓·陆")
        self.assertTrue(all(v.language.startswith("zh") for v in voices))
        self.assertTrue(all(v.description.startswith("Microsoft Edge TTS") for v in voices))
        self.assertEqual(sum(1 for v in voices if v.language == "zh-CN"), 22)
        self.assertEqual(sum(1 for v in voices if v.language == "zh-HK"), 3)
        self.assertEqual(sum(1 for v in voices if v.language == "zh-TW"), 3)
        by_id = {v.id: v for v in voices}
        self.assertEqual(by_id["zh-HK-HiuGaaiNeural"].name, "晓佳·港")
        self.assertEqual(by_id["zh-TW-YunJheNeural"].name, "云哲·台")


class LoadVoicesTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        edge.EdgeTTSProvider._voice_cache = None
        edge.EdgeTTSProvider._voice_cache_at = 0.0
        edge.EdgeTTSProvider._voice_from_fallback = False
        edge.EdgeTTSProvider._voice_lock = asyncio.Lock()
        self.provider = edge.EdgeTTSProvider()
        self.calls = 0
        self.fake = types.ModuleType("edge_tts")

        async def list_voices():
            self.calls += 1
            return LIVE_RAW

        self.fake.list_voices = list_voices
        self.modules_patch = mock.patch.dict(sys.modules, {"edge_tts": self.fake})
        self.modules_patch.start()
        self.addCleanup(self.modules_patch.stop)

    async def test_live_voices_cached_for_long_ttl(self):
        first = await self.provider.list_voices()
        second = await self.provider.list_voices()

        self.assertEqual(len(first), 4)
        self.assertEqual([v.id for v in first], [v.id for v in second])
        self.assertEqual(self.calls, 1)
        self.assertFalse(self.provider._voice_from_fallback)

        # 过期后重新拉取
        self.provider._voice_cache_at -= edge.VOICE_CACHE_TTL + 1
        await self.provider.list_voices()
        self.assertEqual(self.calls, 2)

    async def test_list_voices_filters_by_language_prefix(self):
        cn = await self.provider.list_voices(language="zh-CN")
        self.assertEqual([v.id for v in cn], ["zh-CN-YunyangNeural", "zh-CN-ExperimentalNeural"])

        zh = await self.provider.list_voices(language="ZH")
        self.assertEqual(len(zh), 4)
        # 过滤结果不改变内部缓存
        self.assertEqual(len(await self.provider.list_voices()), 4)
        self.assertEqual(self.calls, 1)

    async def test_failure_falls_back_to_builtin_list_and_retries_after_short_ttl(self):
        async def boom():
            self.calls += 1
            raise RuntimeError("403 rate limited")

        self.fake.list_voices = boom

        first = await self.provider.list_voices()
        self.assertEqual(len(first), 28)
        self.assertEqual(first[0].id, "zh-CN-XiaoxiaoNeural")
        self.assertTrue(self.provider._voice_from_fallback)
        self.assertEqual(self.calls, 1)

        # 回退缓存 300s 内不重复请求
        second = await self.provider.list_voices()
        self.assertEqual(len(second), 28)
        self.assertEqual(self.calls, 1)

        # 超过回退 TTL 但远小于正常 6h TTL：应重试在线列表
        async def recovered():
            self.calls += 1
            return LIVE_RAW

        self.fake.list_voices = recovered
        self.provider._voice_cache_at -= edge.VOICE_FALLBACK_TTL + 1

        third = await self.provider.list_voices()
        self.assertEqual([v.id for v in third][0], "zh-CN-YunyangNeural")
        self.assertEqual(len(third), 4)
        self.assertFalse(self.provider._voice_from_fallback)
        self.assertEqual(self.calls, 2)

        # 恢复成功后回到 6h 缓存：超过回退 TTL 也不应重拉
        self.provider._voice_cache_at -= edge.VOICE_FALLBACK_TTL + 1
        await self.provider.list_voices()
        self.assertEqual(self.calls, 2)

    async def test_empty_live_list_falls_back_to_builtin(self):
        async def empty():
            self.calls += 1
            return [{"ShortName": "en-US-AriaNeural", "Locale": "en-US"}]

        self.fake.list_voices = empty

        voices = await self.provider.list_voices()
        self.assertEqual(len(voices), 28)
        self.assertTrue(self.provider._voice_from_fallback)
        self.assertEqual(self.calls, 1)

    async def test_timeout_falls_back_to_builtin(self):
        async def slow():
            self.calls += 1
            await asyncio.sleep(1)
            return LIVE_RAW

        self.fake.list_voices = slow
        with mock.patch.object(edge, "VOICE_LIST_FETCH_TIMEOUT", 0.05):
            started = time.monotonic()
            voices = await self.provider.list_voices()
            elapsed = time.monotonic() - started

        self.assertEqual(len(voices), 28)
        self.assertTrue(self.provider._voice_from_fallback)
        self.assertEqual(self.calls, 1)
        self.assertLess(elapsed, 0.5)

    async def test_missing_edge_tts_package_raises_provider_error(self):
        with mock.patch.dict(sys.modules, {"edge_tts": None}):
            with self.assertRaises(ProviderError) as ctx:
                await self.provider.list_voices()
        self.assertEqual(ctx.exception.status_code, 500)
        self.assertEqual(ctx.exception.provider, "edge")


if __name__ == "__main__":
    unittest.main()
