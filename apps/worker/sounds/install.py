"""Installs the worker's sound library and the model that hears it (V12-31).

usage: uv run --frozen --no-build --project apps/worker/sounds python apps/worker/sounds/install.py <folder>

`<folder>` is a copy of the library (see `library.py` for what is in it). Run
it as the user the worker runs as: it copies the library into that user's home
(or `SOUND_LIBRARY`) and fetches the model into its cache (about 600 MB, once).
The preview job runs offline afterwards. Running it again adds what is new.
"""

import shutil
import sys
from pathlib import Path

from library import REVISION, Library, Words, folder, model_dir


def main() -> None:
    if len(sys.argv) == 2:
        source, target = Path(sys.argv[1]), folder()
        if not (source / "sounds.json").exists():
            sys.exit(f"{source} is not a sound library: it has no sounds.json")
        target.mkdir(mode=0o700, parents=True, exist_ok=True)
        shutil.copytree(source, target, dirs_exist_ok=True)
    elif len(sys.argv) != 1:
        sys.exit(__doc__)
    model_dir()
    lib = Library()
    missing = [i for i in lib.ids if not lib.file(i).exists()]
    if missing:
        sys.exit(f"{len(missing)} sounds are missing, for example {missing[0]}")
    if len(lib.titles) != len(lib.ids) or not set(lib.ear_ids) <= set(lib.ids):
        sys.exit("the library's files do not belong together: copy it again")
    Words()(["a door closing"])
    print(f"ok: {len(lib.ids)} sounds, heard by the model at {REVISION[:7]}")


if __name__ == "__main__":
    main()
