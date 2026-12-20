"""tts-service 健康状态聚合单元测试。

跑法（在 tts-service 目录）：.venv/bin/python -m unittest discover -s tests -v
"""
import unittest

from app.main import _compute_health_status


class ComputeHealthStatusTests(unittest.TestCase):
    def test_edge_ok_with_unconfigured_mi_is_ok(self):
        # Dockerfile 默认 MI_TTS_ENABLED=1 但未配 key：mi 为 needs_config，
        # 只要 edge 可用，整体应为 ok，避免健康检查误报 degraded。
        providers = [
            {"name": "edge", "enabled": True, "status": "ok"},
            {"name": "mi", "enabled": True, "status": "needs_config", "configured": False},
        ]
        self.assertEqual(_compute_health_status(providers), "ok")

    def test_disabled_provider_does_not_degrade(self):
        providers = [
            {"name": "edge", "enabled": True, "status": "ok"},
            {"name": "mimo", "enabled": False, "status": "disabled"},
        ]
        self.assertEqual(_compute_health_status(providers), "ok")

    def test_all_needs_config_is_degraded(self):
        providers = [
            {"name": "mi", "enabled": True, "status": "needs_config"},
            {"name": "mimo", "enabled": True, "status": "needs_config"},
        ]
        self.assertEqual(_compute_health_status(providers), "degraded")

    def test_empty_providers_is_degraded(self):
        self.assertEqual(_compute_health_status([]), "degraded")

    def test_ok_provider_with_error_status_is_degraded(self):
        providers = [
            {"name": "edge", "enabled": True, "status": "ok"},
            {"name": "mi", "enabled": True, "status": "error"},
        ]
        self.assertEqual(_compute_health_status(providers), "degraded")


if __name__ == "__main__":
    unittest.main()
