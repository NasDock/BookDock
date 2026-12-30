"""MP3 → PCM streaming helpers for real-time TTS over WebSocket.

Uses ffmpeg (bundled via imageio-ffmpeg, or a system binary / FFMPEG_BIN)
to decode a stream of MP3 chunks into raw PCM frames (s16le, mono, 24 kHz)
as soon as audio arrives. The subprocess is fed incrementally so the caller
does not need to buffer the complete MP3 first.
"""
from __future__ import annotations

import asyncio
import logging
import os
import shutil
from typing import AsyncIterator

logger = logging.getLogger("tts.pcm")

# Output format shared with all clients.
PCM_SAMPLE_RATE = 24000
PCM_CHANNELS = 1
PCM_SAMPLE_WIDTH = 2  # bytes (int16 LE)

# Frames yielded to clients: ~42ms at 24 kHz / 16-bit mono.
# Small enough for low latency, large enough to keep WS framing overhead low.
PCM_FRAME_BYTES = 2048


def find_ffmpeg() -> str:
    """Locate an ffmpeg executable.

    Order: explicit env var → imageio-ffmpeg bundled wheel → PATH.
    """
    for env_name in ("FFMPEG_BIN", "TTS_FFMPEG_BIN"):
        candidate = (os.environ.get(env_name) or "").strip()
        if candidate:
            if os.path.exists(candidate) or shutil.which(candidate):
                return candidate
            logger.warning("FFMPEG_BIN=%s does not exist; falling back", candidate)

    try:
        import imageio_ffmpeg  # type: ignore

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and os.path.exists(exe):
            return exe
    except Exception:
        pass

    system = shutil.which("ffmpeg")
    if system:
        return system

    raise RuntimeError(
        "ffmpeg not found. Install imageio-ffmpeg (pip) or ffmpeg on PATH, "
        "or set FFMPEG_BIN to the executable path."
    )


async def decode_mp3_stream_to_pcm(
    chunks: AsyncIterator[bytes],
    *,
    sample_rate: int = PCM_SAMPLE_RATE,
) -> AsyncIterator[bytes]:
    """Decode a stream of MP3 bytes into PCM s16le mono frames.

    The upstream chunk iterator is consumed by a background task feeding
    ffmpeg's stdin while stdout is read incrementally. Cancelling the
    consumer tears down the subprocess cleanly.
    """
    ffmpeg = find_ffmpeg()
    cmd = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "mp3",
        "-i",
        "pipe:0",
        "-f",
        "s16le",
        "-acodec",
        "pcm_s16le",
        "-ac",
        str(PCM_CHANNELS),
        "-ar",
        str(sample_rate),
        "pipe:1",
    ]
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
        limit=1024 * 1024,
    )
    assert proc.stdin is not None and proc.stdout is not None

    feed_error: list[BaseException] = []

    async def _feed() -> None:
        try:
            async for chunk in chunks:
                if not chunk:
                    continue
                proc.stdin.write(chunk)
                await proc.stdin.drain()
        except asyncio.CancelledError:
            raise
        except BaseException as exc:  # upstream provider failure / ffmpeg EPIPE
            if not isinstance(exc, (BrokenPipeError, ConnectionResetError)):
                feed_error.append(exc)
        finally:
            try:
                proc.stdin.close()
            except Exception:
                pass

    feeder = asyncio.create_task(_feed())
    try:
        while True:
            data = await proc.stdout.read(PCM_FRAME_BYTES)
            if not data:
                break
            yield data
        await proc.wait()
        if feed_error:
            raise feed_error[0]
    finally:
        if not feeder.done():
            feeder.cancel()
            try:
                await feeder
            except (asyncio.CancelledError, Exception):
                pass
        if proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
        try:
            await proc.wait()
        except Exception:
            pass
