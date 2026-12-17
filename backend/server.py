"""Konuş Çevir: Windows/Linux üzerinde sadece döngü adresinde çalışan ses çevirici."""
from __future__ import annotations

import argparse
import io
import json
from pathlib import Path
import re
import secrets
import socket
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import BoundedSemaphore, Lock
import time

HOST = "127.0.0.1"
PORT = 8766
LIMIT = 1024 * 1024
BODY_SECONDS = 5
MIN_INTERVAL = 0.6
MAX_SAMPLES = 16_000 * 6   # 2,5–4 saniye için kodlayıcı/kayıt payı
EXTENSION = re.compile(r"[a-p]{32}")
EBML = b"\x1a\x45\xdf\xa3"


class BadAudio(Exception):
    """A request whose body is not a supported short audio recording."""


class Server(ThreadingHTTPServer):
    request_queue_size = 8
    allow_reuse_address = False

    def __init__(self, token, extension_id, translate, port=PORT):
        if EXTENSION.fullmatch(extension_id) is None:
            raise ValueError("Uzantı kimliği, Chrome'daki 32 karakterlik kimlik olmalı.")
        self.token = token.encode("ascii")
        self.origin = f"chrome-extension://{extension_id}"
        self.translate = translate
        self.connections = BoundedSemaphore(8)
        self.inference = Lock()
        self.last_started = -float("inf")
        super().__init__((HOST, port), Handler)

    def process_request(self, request, client_address):
        if not self.connections.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.connections.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.connections.release()

    def handle_error(self, request, client_address):
        # No request-path, user-supplied header, body, secret or traceback.
        pass


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"
    server_version = "KonusCevir"
    sys_version = ""

    def setup(self):
        self.request.settimeout(BODY_SECONDS)
        super().setup()

    def log_message(self, *_args):
        pass

    def send_error(self, code, message=None, explain=None):
        self.reply(code, {"error": "Geçersiz HTTP isteği."})

    def handle_expect_100(self):
        return False

    def single(self, name):
        values = self.headers.get_all(name)
        if values and len(values) == 1:
            return values[0]
        return None

    def is_expected_origin(self):
        return self.single("Origin") == self.server.origin

    def gate(self):
        if (self.client_address[0] != HOST
                or self.single("Host") != f"{HOST}:{self.server.server_port}"
                or not self.is_expected_origin()):
            self.reply(403, {"error": "Bu bağlantı veya uzantı kabul edilmedi."})
            return False
        if self.path != "/translate":
            self.reply(404, {"error": "Yol bulunamadı."})
            return False
        return True

    def reply(self, status, obj=None, *, preflight=False):
        self.close_connection = True
        payload = b"" if obj is None else json.dumps(obj, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Connection", "close")
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if obj is not None:
                self.send_header("Content-Type", "application/json; charset=utf-8")
            if getattr(self, "headers", None) is not None and self.is_expected_origin():
                self.send_header("Access-Control-Allow-Origin", self.server.origin)
                self.send_header("Vary", "Origin")
                if preflight:
                    self.send_header("Access-Control-Allow-Methods", "POST")
                    self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Yerel-Token")
                    self.send_header("Access-Control-Max-Age", "60")
                    if self.single("Access-Control-Request-Private-Network") == "true":
                        self.send_header("Access-Control-Allow-Private-Network", "true")
            self.end_headers()
            if payload:
                self.wfile.write(payload)
        except (ConnectionError, socket.timeout):
            pass

    def do_OPTIONS(self):
        if not self.gate():
            return
        headers = (self.single("Access-Control-Request-Headers") or "").lower().split(",")
        requested = {name.strip() for name in headers if name.strip()}
        if self.single("Access-Control-Request-Method") != "POST" or not requested <= {
            "content-type", "x-yerel-token"
        }:
            self.reply(403, {"error": "Ön kontrolün istek başlıkları kabul edilmedi."})
            return
        self.reply(204, preflight=True)

    def read_body(self, length):
        data = bytearray()
        deadline = time.monotonic() + BODY_SECONDS
        while len(data) < length:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError
            self.request.settimeout(remaining)
            chunk = self.rfile.read1(min(length - len(data), 64 * 1024))
            if not chunk:
                break
            data.extend(chunk)
        self.request.settimeout(BODY_SECONDS)
        return bytes(data)

    def do_POST(self):
        if not self.gate():
            return
        provided = self.single("X-Yerel-Token") or ""
        if not secrets.compare_digest(provided.encode("utf-8"), self.server.token):
            self.reply(401, {"error": "Yerel erişim anahtarı geçersiz."})
            return
        content_type = (self.single("Content-Type") or "").split(";")[0].strip().lower()
        if content_type != "audio/webm":
            self.reply(415, {"error": "Yalnızca audio/webm kabul edilir."})
            return
        if self.headers.get_all("Transfer-Encoding") or self.headers.get_all("Expect"):
            self.reply(400, {"error": "Aktarım kodlaması desteklenmiyor."})
            return
        size = self.single("Content-Length")
        if size is None or re.fullmatch(r"[0-9]{1,10}", size) is None:
            self.reply(411, {"error": "Tek bir geçerli içerik uzunluğu gerekiyor."})
            return
        length = int(size)
        if not 0 < length <= LIMIT:
            self.reply(413, {"error": "Ses parçası boş veya 1 MB sınırını aşıyor."})
            return
        with_attempt = self.server.inference.acquire(blocking=False)
        if not with_attempt:
            self.reply(429, {"error": "Önceki ses parçası hâlâ işleniyor."})
            return
        try:
            now = time.monotonic()
            if now - self.server.last_started < MIN_INTERVAL:
                self.reply(429, {"error": "Ses parçaları çok sık gönderiliyor."})
                return
            self.server.last_started = now
            try:
                body = self.read_body(length)
            except (TimeoutError, socket.timeout):
                self.reply(408, {"error": "Ses parçası zamanında alınamadı."})
                return
            if len(body) != length or not body.startswith(EBML):
                self.reply(400, {"error": "Ses parçası eksik veya WebM biçiminde değil."})
                return
            try:
                text = self.server.translate(body)
            except BadAudio:
                self.reply(422, {"error": "WebM okunamadı veya ses 6 saniyeyi aşıyor."})
                return
            except Exception:
                self.reply(500, {"error": "Yerel model ses parçasını işleyemedi."})
                return
            self.reply(200, {"text": text})
        finally:
            self.server.inference.release()

    def do_GET(self):
        if self.gate():
            self.reply(405, {"error": "Bu yol POST kullanır."})


class Engine:
    def __init__(self, whisper_dir, argos_dir, workers):
        import ctranslate2
        import onnxruntime
        import sentencepiece
        from faster_whisper import WhisperModel

        onnxruntime.disable_telemetry_events()
        self.asr = WhisperModel(str(whisper_dir), device="cpu", compute_type="int8",
                                cpu_threads=workers, num_workers=1)
        self.sp = sentencepiece.SentencePieceProcessor(model_file=str(argos_dir / "sentencepiece.model"))
        config = json.loads((argos_dir / "metadata.json").read_text(encoding="utf-8"))
        if (config.get("from_code"), config.get("to_code")) != ("en", "tr"):
            raise ValueError("Argos model yönü en → tr olmalı.")
        self.prefix = config.get("target_prefix") or None
        self.mt = ctranslate2.Translator(str(argos_dir / "model"), device="cpu", compute_type="int8",
                                        inter_threads=1, intra_threads=workers)

    def decode(self, blob):
        import av
        import numpy as np

        try:
            audio = []
            count = 0
            resampler = av.AudioResampler(format="fltp", layout="mono", rate=16_000)
            with av.open(io.BytesIO(blob), mode="r", format="webm", buffer_size=32_768) as item:
                if len(item.streams.audio) != 1 or len(item.streams.video) != 0:
                    raise BadAudio()
                if item.streams.audio[0].codec_context.name != "opus":
                    raise BadAudio()
                for index, frame in enumerate(item.decode(audio=0)):
                    if index >= 700:
                        raise BadAudio()
                    for sample in resampler.resample(frame):
                        count += sample.samples
                        if count > MAX_SAMPLES:
                            raise BadAudio()
                        audio.append(sample.to_ndarray().reshape(-1))
                for sample in resampler.resample(None):
                    count += sample.samples
                    if count > MAX_SAMPLES:
                        raise BadAudio()
                    audio.append(sample.to_ndarray().reshape(-1))
            if not audio:
                raise BadAudio()
            return np.concatenate(audio).astype("float32", copy=False)
        except (av.error.FFmpegError, OSError, ValueError) as exc:
            raise BadAudio() from exc

    def recognize(self, samples):
        segments, _ = self.asr.transcribe(samples, language="en", beam_size=1,
                                          best_of=1, temperature=0.0,
                                          condition_on_previous_text=False,
                                          max_new_tokens=64, vad_filter=True)
        return " ".join(value for segment in segments if (value := segment.text.strip()))

    def render(self, source):
        if not source.strip():
            return ""
        kwargs = {"target_prefix": [[self.prefix]]} if self.prefix else {}
        result = self.mt.translate_batch([self.sp.encode(source, out_type=str)],
                                         beam_size=1, max_decoding_length=100,
                                         replace_unknowns=True, **kwargs)[0]
        tokens = result.hypotheses[0]
        if self.prefix and tokens[:1] == [self.prefix]:
            tokens = tokens[1:]
        return self.sp.decode(tokens).strip()

    def __call__(self, blob):
        return self.render(self.recognize(self.decode(blob)))

    def warm(self):
        import numpy as np
        # No recordings: force ASR encoder allocation and warm the text model.
        features = self.asr.feature_extractor(np.zeros(16_000 * 4, dtype=np.float32))
        self.asr.encode(features)
        self.render("Hello.")


ARGOS_URL = "https://argos-net.com/v1/translate-en_tr-1_5.argosmodel"
ARGOS_SHA256 = "2d553a00880a0c21dea5b1c375535659e6bf18c9bf2ce9847c2a2fd2ff50316a"
ARGOS_COMPONENTS = (
    "metadata.json", "sentencepiece.model", "model/model.bin", "model/shared_vocabulary.txt"
)
WHISPER_COMPONENTS = ("config.json", "model.bin", "tokenizer.json")


def ready(directory, names):
    return all((directory / name).is_file() for name in names)


def setup_models(cache, archive=None):
    import hashlib
    import os
    import shutil
    import tempfile
    import urllib.request
    import zipfile
    from faster_whisper.utils import download_model

    cache.mkdir(parents=True, exist_ok=True)
    whisper = cache / "whisper-tiny-en"
    argos = cache / "argos-en-tr"
    if not ready(whisper, WHISPER_COMPONENTS):
        if whisper.exists():
            raise ValueError("Whisper model klasörü eksik. Farklı bir --models-dir seçin.")
        print("Whisper tiny.en indiriliyor…", flush=True)
        with tempfile.TemporaryDirectory(dir=cache) as work:
            stage = Path(work) / "whisper"
            download_model("tiny.en", output_dir=str(stage), use_auth_token=False)
            if not ready(stage, WHISPER_COMPONENTS):
                raise OSError("Whisper indirilemedi.")
            os.replace(stage, whisper)
    if not ready(argos, ARGOS_COMPONENTS):
        if argos.exists():
            raise ValueError("Argos model klasörü eksik. Farklı bir --models-dir seçin.")
        print("Argos İngilizce → Türkçe modeli hazırlanıyor…", flush=True)
        with tempfile.TemporaryDirectory(dir=cache) as work:
            stage = Path(work) / "argos"
            source = archive
            if source is None:
                source = Path(work) / "tr.argosmodel"
                with urllib.request.urlopen(ARGOS_URL, timeout=25) as remote, source.open("xb") as local:
                    limit = 150 * 1024 * 1024
                    total = 0
                    while block := remote.read(1024 * 1024):
                        total += len(block)
                        if total > limit:
                            raise OSError("Argos indirme boyutu beklenenden büyük.")
                        local.write(block)
            with source.open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != ARGOS_SHA256:
                    raise ValueError("Argos arşivi doğrulanamadı.")
                stream.seek(0)
                with zipfile.ZipFile(stream) as zipped:
                    for component in ARGOS_COMPONENTS:
                        dest = stage / component
                        dest.parent.mkdir(parents=True, exist_ok=True)
                        with zipped.open("translate-en_tr-1_5/" + component) as original, dest.open("xb") as out:
                            shutil.copyfileobj(original, out)
            os.replace(stage, argos)
    print("Modeller hazır. Normal başlatma sırasında internet gerekmez.", flush=True)


def main(argv=None):
    import os
    import sys

    parser = argparse.ArgumentParser(description="Yerel İngilizce → Türkçe konuşma çevirisi.")
    parser.add_argument("--models-dir", type=Path, default=Path(__file__).resolve().parent / ".models")
    parser.add_argument("--setup-models", action="store_true", help="Model dosyalarını bir kez indir.")
    parser.add_argument("--argos-archive", type=Path, help="Setup sırasında doğrulanmış yerel argosmodel kullan.")
    parser.add_argument("--extension-id", help="chrome://extensions sayfasındaki Konuş Çevir uzantı kimliği.")
    parser.add_argument("--threads", type=int, choices=range(1, 17), metavar="1..16",
                        default=min(4, os.cpu_count() or 1), help="Yerel model CPU iş parçacığı sayısı.")
    args = parser.parse_args(argv)
    if args.argos_archive and not args.setup_models:
        parser.error("--argos-archive yalnızca --setup-models ile kullanılabilir.")
    if args.setup_models:
        try:
            setup_models(args.models_dir, args.argos_archive)
        except (OSError, ValueError, ImportError, RuntimeError) as exc:
            print(f"Model kurulumu tamamlanamadı: {exc}", file=sys.stderr)
            return 1
        return 0
    if not args.extension_id or EXTENSION.fullmatch(args.extension_id) is None:
        parser.error("--extension-id için geçerli bir Chrome kimliği gerekiyor.")
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    whisper = args.models_dir / "whisper-tiny-en"
    argos = args.models_dir / "argos-en-tr"
    if not ready(whisper, WHISPER_COMPONENTS) or not ready(argos, ARGOS_COMPONENTS):
        print("Yerel modeller eksik. Önce python server.py --setup-models çalıştırın.", file=sys.stderr)
        return 1
    try:
        print("Yerel modeller başlatılıyor…", flush=True)
        engine = Engine(whisper, argos, args.threads)
        engine.warm()
        token = secrets.token_urlsafe(32)
        with Server(token, args.extension_id, engine) as server:
            print(f"Hazır: http://{HOST}:{PORT}/translate", flush=True)
            print(f"Yalnızca bu oturumun yerel erişim anahtarı: {token}", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        print("\nSunucu kapatıldı.", flush=True)
    except (OSError, ValueError, ImportError, RuntimeError) as exc:
        print(f"Yerel sunucu açılamadı: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
