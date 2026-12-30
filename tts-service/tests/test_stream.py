"""实时流式 TTS 辅助函数单元测试。

跑法（在 tts-service 目录）：.venv/bin/python -m unittest discover -s tests -v
"""
import unittest

from app.main import split_text_segments


class SplitTextSegmentsTests(unittest.TestCase):
    def test_splits_when_sentence_limit_exceeded(self):
        text = "第一句话。第二句话！第三句话？第四句话。第五句话！"
        segs = split_text_segments(text, max_len=20)
        self.assertTrue(len(segs) >= 2)
        self.assertEqual("".join(segs), text)
        self.assertTrue(all(len(s) <= 20 for s in segs))

    def test_merges_short_sentences_up_to_limit(self):
        text = "短句一。短句二。短句三。"
        segs = split_text_segments(text, max_len=180)
        self.assertEqual(segs, ["短句一。短句二。短句三。"])

    def test_hard_splits_overlong_sentence(self):
        text = "很长的一句话" * 40
        segs = split_text_segments(text, max_len=180)
        self.assertTrue(len(segs) > 1)
        self.assertTrue(all(len(s) <= 180 for s in segs))

    def test_empty_text(self):
        self.assertEqual(split_text_segments("   ", max_len=180), [])


if __name__ == "__main__":
    unittest.main()
