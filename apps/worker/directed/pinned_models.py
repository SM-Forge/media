"""The directed voice's model, at one pinned revision (V12-21; as SEC-1 did for the clone).

Fetched once by `fetch_models.py`; the voice job then runs offline and reads
it from the cache.
"""

from pathlib import Path

REPO = "mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-bf16"
# The commit the owner's approved take was made with (2026-12-24).
REVISION = "52f4770fd9726457eae3d3b6aa92047a25a10776"
FILES = ["*.json", "*.safetensors", "merges.txt", "speech_tokenizer/*"]


def model_dir() -> Path:
    """The model's folder at the pinned revision: from the cache, or downloaded if allowed."""
    from huggingface_hub import snapshot_download

    return Path(snapshot_download(repo_id=REPO, revision=REVISION, allow_patterns=FILES))
