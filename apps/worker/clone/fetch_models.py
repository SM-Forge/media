"""Fetches the clone's models once, so no voice job downloads them (ADR-M7, V1-27b).

usage: uv run --frozen --no-build --project apps/worker/clone python apps/worker/clone/fetch_models.py
Loads each Chatterbox model the voice job uses (English, Multilingual, voice
conversion) on the CPU: that fills the Hugging Face cache of the user who runs
it, and proves the environment works. Run it as the user the worker runs as.
"""

import os

os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

import torch  # noqa: E402


def main() -> None:
    load = torch.load
    torch.load = lambda *a, **k: load(*a, **{**k, "map_location": k.get("map_location") or "cpu"})
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS
    from chatterbox.tts import ChatterboxTTS
    from chatterbox.vc import ChatterboxVC

    for name, model in [
        ("English", ChatterboxTTS),
        ("Multilingual", ChatterboxMultilingualTTS),
        ("voice conversion", ChatterboxVC),
    ]:
        device = torch.device("cpu") if model is ChatterboxMultilingualTTS else "cpu"
        model.from_pretrained(device=device)
        print(f"ok: {name}")


if __name__ == "__main__":
    main()
