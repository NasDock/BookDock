"""实时流式 TTS 辅助函数单元测试。

跑法（在 tts-service 目录）：.venv/bin/python -m unittest discover -s tests -v
"""
import unittest

from app.main import split_text_segments, split_ws_segments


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

    def test_first_segment_capped_at_boundary(self):
        text = "第一句话。第二句话！第三句话？第四句话。第五句话！"
        segs = split_text_segments(text, max_len=20, first_max_len=8)
        # 首段在 8 字内、优先切在句号处
        self.assertEqual(segs[0], "第一句话。")
        self.assertTrue(all(len(s) <= 20 for s in segs[1:]))
        self.assertEqual("".join(segs), text)

    def test_first_segment_hard_cut_without_punctuation(self):
        text = "很长的一句话" * 10  # 60 字无标点
        segs = split_text_segments(text, max_len=20, first_max_len=8)
        self.assertEqual(len(segs[0]), 8)
        self.assertTrue(all(len(s) <= 20 for s in segs[1:]))
        self.assertEqual("".join(segs), text)

    def test_first_segment_not_applied_for_short_text(self):
        text = "短句一。短句二。"
        segs = split_text_segments(text, max_len=180, first_max_len=24)
        self.assertEqual(segs, [text])
        # 未指定 first_max_len 时与旧行为一致
        self.assertEqual(split_text_segments(text, max_len=180), [text])

    def test_ws_segments_first_shorter_than_rest(self):
        text = "第一章 夜行\n夜色像一块浸了水的绸布，缓缓覆盖住整座小城。巷口的灯亮起来，风从河边吹过，带着潮湿的桂花香。"
        segs = split_ws_segments(text)
        self.assertGreater(len(segs), 1)
        self.assertLessEqual(len(segs[0]), 24)
        self.assertTrue(all(len(s) <= 120 for s in segs[1:]))
        self.assertEqual("".join(segs).replace("\n", ""), text.replace("\n", ""))


if __name__ == "__main__":
    unittest.main()
