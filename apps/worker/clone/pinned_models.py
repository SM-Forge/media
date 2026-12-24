"""The clone's models, at one pinned revision (SEC-1, #141).

Chatterbox's `from_pretrained` downloads from the Hugging Face `main` branch,
so a change upstream would change the models a job loads. Here every model
comes from one commit of `ResembleAI/chatterbox`, fetched once by
`fetch_models.py`; the voice job then runs offline (`HF_HUB_OFFLINE=1`) and
reads them from the cache.
"""

from pathlib import Path

REPO = "ResembleAI/chatterbox"
# The commit the T1/T2 takes and the V1-27b runs used (2026-12-23).
REVISION = "5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18"
# What each model's `from_local` reads.
FILES = {
    "en": ["ve.safetensors", "t3_cfg.safetensors", "s3gen.safetensors", "tokenizer.json", "conds.pt"],
    "mtl": [
        "ve.pt",
        "t3_mtl23ls_v2.safetensors",
        "s3gen.pt",
        "grapheme_mtl_merged_expanded_v1.json",
        "conds.pt",
        "Cangjie5_TC.json",
    ],
    "vc": ["s3gen.safetensors", "conds.pt"],
}


def model_dir(kind: str) -> Path:
    """The folder with `kind`'s files at the pinned revision: from the cache, or downloaded if allowed."""
    from huggingface_hub import snapshot_download

    return Path(snapshot_download(repo_id=REPO, revision=REVISION, allow_patterns=FILES[kind]))
