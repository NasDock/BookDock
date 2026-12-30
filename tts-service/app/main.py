"""BookDock TTS Service — FastAPI entrypoint.

Endpoints:
  GET  /health                           - service + per-provider health
  GET  /providers                        - list registered provider names
  GET  /providers/{name}/voices          - list voices for a provider
  POST /synthesize                       - synthesize text to audio (mp3/wav)
  WS   /ws/tts                           - real-time streaming synthesis (PCM / MP3 segments)

WebSocket protocol (JSON text frames + binary audio frames):
  client -> {"type":"start","id":"job1","text":"...","voice":"zh-CN-YunyangNeural",
             "provider":"edge","rate":1,"pitch":1,"volume":1,
             "format":"pcm" | "mp3-segments"}
  client -> {"type":"cancel","id":"job1"}
  server -> {"type":"start","id":"job1","format":"pcm","sampleRate":24000,
             "channels":1,"encoding":"s16le", ...}
  server -> <binary PCM s16le mono 24kHz frames>
  server -> {"type":"end","id":"job1","bytes":123,"durationMs":456}
For format="mp3-segments" each segment is preceded by
  server -> {"type":"segment","id":"job1","seq":0,"total":3}
  server -> <binary complete mp3 for this segment>
Errors are sent as {"type":"error","id":"job1","message":"..."}.

Run:
  pip install -r requirements.txt
  uvicorn app.main:app --host 0.0.0.0 --port 5001

Note: default port is 5001 (not 5000) because macOS AirPlay Receiver
owns port 5000 by default and would answer TTS requests with HTTP 403.
Override with the TTS_PORT env var if needed.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import time
from typing import Optional

from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .pcm import PCM_CHANNELS, PCM_SAMPLE_RATE, PCM_SAMPLE_WIDTH, decode_mp3_stream_to_pcm
from .registry import get_registry
from .providers.base import ProviderError, VoiceInfo

logging.basicConfig(
    level=os.environ.get("TTS_LOG_LEVEL", "INFO"),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("tts.main")

# Ensure default providers are registered on import.
get_registry()

app = FastAPI(
    title="BookDock TTS Service",
    description="Provider-pluggable TTS (Edge, Mi, …) for BookDock audio reading.",
    version="2.0.0",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class SynthesizeRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=10000, description="Text to synthesize")
    voice: str = Field(..., description="Voice id (provider-specific)")
    provider: Optional[str] = Field(default=None, description="Provider name; defaults to first enabled")
    rate: float = Field(default=1.0, ge=0.25, le=4.0, description="Rate multiplier (1.0 = normal)")
    pitch: float = Field(default=1.0, ge=0.0, le=2.0, description="Pitch multiplier")
    volume: float = Field(default=1.0, ge=0.0, le=2.0, description="Volume multiplier")
    audio_format: str = Field(default="mp3", pattern="^(mp3|wav)$")


class HealthResponse(BaseModel):
    status: str
    providers: list[dict]


class VoicesResponse(BaseModel):
    provider: str
    voices: list[dict]


def _compute_health_status(provider_info: list[dict]) -> str:
    """聚合 provider 健康状态。

    - 至少一个 provider 为 ok，且其余仅处于 disabled / needs_config（可选但未配置）
      时，服务整体为 ok；避免默认开启但未填 key 的 mi/mimo 把可用服务误报为 degraded。
    - 没有任何 ok provider，或出现异常状态时，返回 degraded。
    """
    statuses = [info.get("status") for info in provider_info]
    if "ok" not in statuses:
        return "degraded"
    if any(status not in ("ok", "disabled", "needs_config") for status in statuses):
        return "degraded"
    return "ok"


@app.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    reg = get_registry()
    provider_info: list[dict] = []
    for prov in reg.all():
        info = await prov.health()
        provider_info.append(info)
    return HealthResponse(
        status=_compute_health_status(provider_info),
        providers=provider_info,
    )


@app.get("/providers")
async def list_providers():
    reg = get_registry()
    return {
        "providers": [
            await p.health() for p in reg.all()
        ],
        "default": _pick_default_provider(reg),
    }


@app.get("/providers/{name}/voices", response_model=VoicesResponse)
async def list_voices(
    name: str,
    language: Optional[str] = Query(default=None, description="Filter by language prefix, e.g. 'zh'"),
) -> VoicesResponse:
    reg = get_registry()
    try:
        prov = reg.get(name)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    try:
        voices = await prov.list_voices(language=language)
    except ProviderError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    return VoicesResponse(provider=name, voices=[v.to_dict() for v in voices])


@app.post("/synthesize")
async def synthesize(request: SynthesizeRequest):
    reg = get_registry()
    provider_name = request.provider or _pick_default_provider(reg)
    if not provider_name:
        raise HTTPException(status_code=503, detail="No TTS provider available")

    try:
        prov = reg.get(provider_name)
    except KeyError as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown provider: {provider_name}. Available: {reg.list_names()}",
        ) from exc

    if not prov.enabled:
        raise HTTPException(status_code=503, detail=f"Provider {provider_name} is disabled")

    started = time.time()
    try:
        audio = await prov.synthesize(
            request.text,
            request.voice,
            rate=request.rate,
            pitch=request.pitch,
            volume=request.volume,
            audio_format=request.audio_format,
        )
    except ProviderError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    elapsed = time.time() - started
    logger.info(
        "synthesize provider=%s voice=%s chars=%d bytes=%d elapsed=%.2fs",
        provider_name,
        request.voice,
        len(request.text),
        len(audio),
        elapsed,
    )

    media_type = "audio/mpeg" if request.audio_format == "mp3" else "audio/wav"
    return Response(
        content=audio,
        media_type=media_type,
        headers={
            "Content-Length": str(len(audio)),
            "X-Provider": provider_name,
            "X-Voice": request.voice,
            "X-Elapsed": f"{elapsed:.3f}",
        },
    )


def _pick_default_provider(reg) -> Optional[str]:
    """Return the first enabled provider, or None."""
    for prov in reg.all():
        if prov.enabled:
            return prov.name
    return None


# ─── WebSocket real-time streaming ───────────────────────────────────────────

MAX_WS_TEXT = int(os.environ.get("TTS_WS_MAX_TEXT", "10000"))
DEFAULT_WS_VOICES = {
    "edge": "zh-CN-YunyangNeural",
    "mi": "mi-xiaoyou-female",
}
SEGMENT_MAX_CHARS = 120
# 首段刻意切短（约 5-6 秒音频），让移动端首段 MP3 尽快到达开始播放；
# 后续段仍用 SEGMENT_MAX_CHARS。可用 TTS_WS_FIRST_SEGMENT_CHARS 覆盖。
SEGMENT_FIRST_MAX_CHARS = int(os.environ.get("TTS_WS_FIRST_SEGMENT_CHARS", "24"))
# 首段尽量在这些边界处切开（全角/半角标点、换行、空格）。
_FIRST_SEGMENT_BOUNDARIES = "。！？!?；;，,、：:）)】」』\n \t"


def _split_first_segment(text: str, first_max: int) -> tuple[str, str]:
    """取首段：长度不超过 first_max，优先在最靠近 first_max 的标点/空白处切开，
    找不到边界时硬切；至少保留一半长度避免首段过短导致后续缓冲不足。"""
    if len(text) <= first_max:
        return text, ""
    floor = max(1, first_max // 2)
    cut = -1
    for i in range(first_max, floor - 1, -1):
        if text[i - 1] in _FIRST_SEGMENT_BOUNDARIES:
            cut = i
            break
    if cut <= 0:
        cut = first_max
    return text[:cut].strip(), text[cut:].strip()


def split_text_segments(
    text: str,
    max_len: int = SEGMENT_MAX_CHARS,
    first_max_len: Optional[int] = None,
) -> list[str]:
    """Split text into short sentence-level segments for mp3-segments mode.

    Each segment is synthesized independently and returned as a complete,
    self-contained MP3 file so clients without PCM/WebAudio support (e.g.
    React Native TrackPlayer) can queue and play them as they arrive.

    When ``first_max_len`` is given, the first segment is capped to that many
    characters (cut at a nearby punctuation/space boundary when possible) so
    first-audio latency stays low; remaining text uses ``max_len``.
    """
    text = text.strip()
    if not text:
        return []
    out: list[str] = []
    if first_max_len and first_max_len > 0 and len(text) > first_max_len:
        head, tail = _split_first_segment(text, min(first_max_len, max_len))
        if head:
            out.append(head)
        text = tail
        if not text:
            return out
    sentences = [s.strip() for s in re.split(r"(?<=[。！？!?；;\n])", text) if s.strip()]
    buf = ""
    for sentence in sentences:
        if len(sentence) > max_len:
            if buf:
                out.append(buf)
                buf = ""
            rest = sentence
            while len(rest) > max_len:
                cut = -1
                for i in range(max_len, max_len // 3, -1):
                    if rest[i - 1] in "，,、：:）)】」』 \t":
                        cut = i
                        break
                if cut <= 0:
                    cut = max_len
                out.append(rest[:cut].strip())
                rest = rest[cut:].strip()
            if rest:
                buf = rest
            continue
        candidate = (buf + sentence) if buf else sentence
        if len(candidate) > max_len and buf:
            out.append(buf)
            buf = sentence
        else:
            buf = candidate
    if buf:
        out.append(buf)
    return [s for s in out if s]


def split_ws_segments(text: str) -> list[str]:
    """mp3-segments 任务的实际分段：首段更短以降低首音延迟，后续段沿用上限。"""
    return split_text_segments(
        text, max_len=SEGMENT_MAX_CHARS, first_max_len=SEGMENT_FIRST_MAX_CHARS
    )


def _clamp_float(value, default: float, low: float, high: float) -> float:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return default
    if v != v:  # NaN
        return default
    return max(low, min(high, v))


async def _run_ws_job(send_json, send_bytes, msg: dict) -> None:
    """Synthesize one job on an accepted WebSocket connection."""
    job_id = str(msg.get("id") or "job")
    text = (msg.get("text") or "").strip()
    fmt = str(msg.get("format") or "pcm").lower()
    if not text:
        await send_json({"type": "error", "id": job_id, "message": "text is empty"})
        return
    if len(text) > MAX_WS_TEXT:
        await send_json(
            {
                "type": "error",
                "id": job_id,
                "message": f"text too long ({len(text)} > {MAX_WS_TEXT}); split into smaller paragraphs",
            }
        )
        return

    reg = get_registry()
    provider_name = msg.get("provider") or _pick_default_provider(reg)
    if not provider_name:
        await send_json({"type": "error", "id": job_id, "message": "No TTS provider available"})
        return
    try:
        prov = reg.get(provider_name)
    except KeyError:
        await send_json(
            {
                "type": "error",
                "id": job_id,
                "message": f"Unknown provider: {provider_name}. Available: {reg.list_names()}",
            }
        )
        return
    if not prov.enabled:
        await send_json(
            {"type": "error", "id": job_id, "message": f"Provider {provider_name} is disabled"}
        )
        return

    voice = (str(msg.get("voice") or "")).strip() or DEFAULT_WS_VOICES.get(
        provider_name, "zh-CN-XiaoxiaoNeural"
    )
    rate = _clamp_float(msg.get("rate"), 1.0, 0.25, 4.0)
    pitch = _clamp_float(msg.get("pitch"), 1.0, 0.0, 2.0)
    volume = _clamp_float(msg.get("volume"), 1.0, 0.0, 2.0)

    started = time.time()
    try:
        if fmt == "mp3-segments":
            segments = split_ws_segments(text)
            await send_json(
                {
                    "type": "start",
                    "id": job_id,
                    "format": "mp3-segments",
                    "segments": len(segments),
                    "provider": provider_name,
                    "voice": voice,
                }
            )
            total_bytes = 0
            for seq, seg in enumerate(segments):
                audio = await prov.synthesize(
                    seg,
                    voice,
                    rate=rate,
                    pitch=pitch,
                    volume=volume,
                    audio_format="mp3",
                )
                if not audio:
                    continue
                total_bytes += len(audio)
                await send_json(
                    {
                        "type": "segment",
                        "id": job_id,
                        "seq": seq,
                        "total": len(segments),
                        "bytes": len(audio),
                    }
                )
                await send_bytes(audio)
            elapsed = time.time() - started
            logger.info(
                "ws mp3-segments provider=%s voice=%s chars=%d segments=%d bytes=%d elapsed=%.2fs",
                provider_name,
                voice,
                len(text),
                len(segments),
                total_bytes,
                elapsed,
            )
            await send_json(
                {
                    "type": "end",
                    "id": job_id,
                    "format": "mp3-segments",
                    "segments": len(segments),
                    "bytes": total_bytes,
                }
            )
            return

        # Default: raw PCM s16le mono 24kHz streamed as it is decoded.
        await send_json(
            {
                "type": "start",
                "id": job_id,
                "format": "pcm",
                "sampleRate": PCM_SAMPLE_RATE,
                "channels": PCM_CHANNELS,
                "encoding": "s16le",
                "provider": provider_name,
                "voice": voice,
            }
        )
        total_bytes = 0
        async for frame in decode_mp3_stream_to_pcm(
            prov.synthesize_stream(
                text,
                voice,
                rate=rate,
                pitch=pitch,
                volume=volume,
                audio_format="mp3",
            ),
            sample_rate=PCM_SAMPLE_RATE,
        ):
            total_bytes += len(frame)
            await send_bytes(frame)
        duration_ms = round(total_bytes / (PCM_SAMPLE_RATE * PCM_SAMPLE_WIDTH) * 1000)
        elapsed = time.time() - started
        logger.info(
            "ws pcm provider=%s voice=%s chars=%d bytes=%d durationMs=%d elapsed=%.2fs",
            provider_name,
            voice,
            len(text),
            total_bytes,
            duration_ms,
            elapsed,
        )
        await send_json(
            {
                "type": "end",
                "id": job_id,
                "format": "pcm",
                "bytes": total_bytes,
                "durationMs": duration_ms,
            }
        )
    except asyncio.CancelledError:
        logger.info("ws job cancelled id=%s", job_id)
        raise
    except ProviderError as exc:
        await send_json({"type": "error", "id": job_id, "message": str(exc)})
    except Exception as exc:  # noqa: BLE001 - surface error to client
        logger.exception("ws job failed id=%s", job_id)
        await send_json({"type": "error", "id": job_id, "message": f"TTS stream failed: {exc}"})


@app.websocket("/ws/tts")
async def tts_stream(websocket: WebSocket):
    await websocket.accept()
    send_lock = asyncio.Lock()

    async def send_json(payload: dict) -> None:
        async with send_lock:
            await websocket.send_json(payload)

    async def send_bytes(data: bytes) -> None:
        async with send_lock:
            await websocket.send_bytes(data)

    current_task: Optional[asyncio.Task] = None
    current_id: Optional[str] = None

    async def cancel_current() -> None:
        nonlocal current_task, current_id
        task = current_task
        if task is None:
            return
        current_task = None
        was_running = not task.done()
        if was_running:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
        # 仅在真正中断运行中的任务时通知 cancelled；已正常结束的任务不再重复发事件。
        if was_running and current_id is not None:
            with contextlib.suppress(Exception):
                await send_json({"type": "cancelled", "id": current_id})
        current_id = None

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                await send_json({"type": "error", "message": "invalid JSON message"})
                continue
            mtype = msg.get("type")
            if mtype == "cancel":
                target = msg.get("id")
                if target is None or target == current_id:
                    await cancel_current()
                continue
            if mtype == "start":
                await cancel_current()
                current_id = str(msg.get("id") or "job")
                current_task = asyncio.create_task(
                    _run_ws_job(send_json, send_bytes, msg)
                )
                continue
            await send_json({"type": "error", "message": f"unknown message type: {mtype}"})
    except WebSocketDisconnect:
        pass
    except Exception:
        logger.debug("ws connection ended unexpectedly", exc_info=True)
    finally:
        task = current_task
        current_task = None
        if task is not None and not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task


if __name__ == "__main__":
    import uvicorn

    # 5000 is occupied by macOS AirPlay Receiver by default; use 5001 to avoid
    # local dev hitting a 403 from a non-TTS service. Overridable via TTS_PORT.
    port = int(os.environ.get("TTS_PORT", "5001"))
    uvicorn.run(app, host="0.0.0.0", port=port, log_level="info")
