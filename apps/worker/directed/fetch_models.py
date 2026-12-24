"""Fetches the directed voice's model once, at its pinned revision (about 4.5 GB; ADR-M7, V12-21).

usage: uv run --frozen --no-build --project apps/worker/directed python apps/worker/directed/fetch_models.py
Then loads it, which proves the environment works. Run it as the user the
worker runs as: it fills that user's Hugging Face cache. The voice job runs
offline afterwards.
"""

from pinned_models import REVISION, model_dir


def main() -> None:
    from mlx_audio.tts.utils import load_model

    load_model(model_dir())
    print(f"ok: the directed voice at {REVISION[:7]}")


if __name__ == "__main__":
    main()
