#!/usr/bin/env python3
"""Factory edition of Codex Image Studio. Requires Python 3.11+."""
import argparse
import base64
import json
import os
import secrets
import struct
from pathlib import Path
from urllib import error, parse, request


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def configuration():
    source = os.environ
    if not source.get("FACTORY_IMAGE_API_KEY"):
        path = Path.home() / ".codex/secrets/factory-image.env"
        source = {}
        if path.exists():
            if not path.is_file() or path.is_symlink() or (os.name == "posix" and path.stat().st_mode & 0o077):
                raise SystemExit("Use a private regular config file with mode 600.")
            for line in path.read_text(encoding="utf8").splitlines():
                key, _, value = line.partition("=")
                source[key.strip()] = value.strip().strip("\'\"")
    key = source.get("FACTORY_IMAGE_API_KEY")
    if not key:
        raise SystemExit("Missing FACTORY_IMAGE_API_KEY. Configure it locally.")
    url = source.get("FACTORY_IMAGE_BASE_URL", "https://ai.factory.pub/v1").rstrip("/")
    parts = parse.urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.username is not None or parts.query or parts.fragment:
        raise SystemExit("Expected a trusted HTTPS base URL without credentials or query.")
    return key, url, source.get("FACTORY_IMAGE_MODEL") or "gpt-image-2.6-sunburst"


def prepare(job, default_model):
    out = Path(job["out"])
    fmt = {".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp", ".png": "png", ".gif": "gif"}.get(out.suffix.lower())
    if not fmt or not job["prompt"].strip() or out.exists() or out.is_symlink():
        raise SystemExit("Provide a prompt and a new .png, .jpg, .webp or .gif file.")
    params = dict(model=job.get("model") or default_model, prompt=job["prompt"],
                  size=job.get("size", "auto"), quality=job.get("quality", "auto"),
                  output_format=fmt, response_format="b64_json", n=1)
    if fmt == "gif":
        frames, delay = job.get("frames", 9), job.get("delay", 200)
        if type(frames) is not int or not 2 <= frames <= 16 or type(delay) is not int or not 20 <= delay <= 2000:
            raise SystemExit("Expected 2–16 frames and 20–2000 milliseconds.")
        params.update(frame_count=frames, frame_duration_ms=delay)
    images = [Path(p) for p in job.get("images", [])]
    if len(images) > 6 or sum(p.stat().st_size for p in images) > 60 << 20:
        raise SystemExit("At most six references and 60 MiB total.")
    for p in images:
        if p.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp") or not p.is_file():
            raise SystemExit("Use static PNG, JPEG or WebP references.")
    return out, params, images


def multipart(params, images):
    boundary = secrets.token_hex(24)
    parts = []
    for name, value in params.items():
        parts.append(f'Content-Disposition: form-data; name="{name}"\r\n\r\n{value}'.encode())
    for i, p in enumerate(images):
        ext = p.suffix.lower()[1:]
        mime = "jpeg" if ext == "jpg" else ext
        field = "image[]" if len(images) > 1 else "image"
        header = f'Content-Disposition: form-data; name="{field}"; filename="ref{i}.{ext}"\r\nContent-Type: image/{mime}\r\n\r\n'
        parts.append(header.encode() + p.read_bytes())
    marker = b"--" + boundary.encode()
    return b"".join(marker + b"\r\n" + part + b"\r\n" for part in parts) + marker + b"--\r\n", "multipart/form-data; boundary=" + boundary


def generate(config, out, params, images):
    key, url, _ = config
    body, mime = multipart(params, images) if images else (json.dumps(params).encode(), "application/json")
    endpoint = url + ("/images/edits" if images else "/images/generations")
    req = request.Request(endpoint, data=body, headers={
        "Authorization": "Bearer " + key, "Content-Type": mime, "User-Agent": "Factory-Image-Studio/1.0.0"})
    out.parent.mkdir(parents=True, exist_ok=True)
    try:
        with request.build_opener(NoRedirect).open(req, timeout=300) as response:
            data = base64.b64decode(json.load(response)["data"][0]["b64_json"], validate=True)
    except error.HTTPError as exc:
        raise SystemExit(f"HTTP {exc.code}. Check usage before retrying.") from None
    except (OSError, ValueError, TypeError, KeyError, IndexError):
        raise SystemExit("Unconfirmed result. Check usage before retrying.") from None
    dimensions = ""
    if data.startswith((b"GIF87a", b"GIF89a")):
        fmt = "gif"
        dimensions = "%dx%d" % struct.unpack_from("<HH", data, 6)
    elif data.startswith(b"\x89PNG\r\n\x1a\n"):
        fmt = "png"
        dimensions = "%dx%d" % struct.unpack_from(">II", data, 16)
    elif data.startswith(b"\xff\xd8\xff"):
        fmt = "jpeg"
    elif data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        fmt = "webp"
    else:
        raise SystemExit("Unknown image format.")
    if fmt != params["output_format"]:
        out = out.with_suffix("." + fmt)
        print("Provider returned another format:", fmt)
    with out.open("xb") as target:
        target.write(data)
    print(out, dimensions)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--batch", type=Path)
    parser.add_argument("--image", dest="images", action="append", default=[])
    for field in ("prompt", "out", "model", "size", "quality"):
        parser.add_argument("--" + field, default=argparse.SUPPRESS)
    for field in ("frames", "delay"):
        parser.add_argument("--" + field, type=int, default=argparse.SUPPRESS)
    args = parser.parse_args()
    config = configuration()
    if args.check:
        print("Local configuration present. No network request sent.")
        return
    if args.batch:
        jobs = [json.loads(line) for line in args.batch.read_text(encoding="utf8").splitlines() if line.strip()]
    else:
        if not hasattr(args, "prompt") or not hasattr(args, "out"):
            parser.error("Provide --prompt and --out, or --batch.")
        jobs = [vars(args)]
    prepared = [prepare(job, config[2]) for job in jobs]
    if len({out.resolve() for out, _, _ in prepared}) != len(jobs):
        parser.error("Duplicate output paths.")
    for job in prepared:
        generate(config, *job)


if __name__ == "__main__":
    main()
