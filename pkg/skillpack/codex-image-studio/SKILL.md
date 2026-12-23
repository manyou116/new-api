---
name: codex-image-studio
description: Create, edit and batch-produce images including animated GIFs with the user's Factory image API. Use for Factory image requests and reference-guided project artwork.
---

# Codex Image Studio

Use Python 3.11+ and the included scripts/generate_image.py relative to this skill. No pip packages are needed.
Run with --check first. Ask the user to set FACTORY_IMAGE_API_KEY locally in ~/.codex/secrets/factory-image.env (owner-only permissions) or in the process environment. Never request the key in chat, print it, or change global OpenAI settings. The endpoint defaults to https://ai.factory.pub/v1. To use another trusted Factory route, configure FACTORY_IMAGE_BASE_URL alongside its key in the same source. Optional FACTORY_IMAGE_MODEL overrides the default gpt-image-2.6-sunburst.

- Generate: python3 scripts/generate_image.py --prompt "..." --out artwork.png
- Edit: append --image reference.png for each static PNG, JPEG or WebP. Describe what to preserve from each reference.
- Animate: use --out loop.gif --frames 9 --delay 200 with a GIF-capable model. Describe the motion and loop. Prefer auto size; the service may choose a different resolution.
- Batch: use --batch jobs.jsonl instead, one JSON object per line with prompt, out, and optional model, size, quality, images (array of paths), frames, delay. Confirm the number of paid jobs with the user before sending a batch.

Preserve the user's requested composition, palette and constraints. Save under the current workspace unless directed otherwise. Each request may incur a charge. Never repeat an ambiguous failure automatically. Inspect the result and report its path and actual dimensions where available.
