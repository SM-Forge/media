"""Can this process use the Mac's GPU (T6, V1-26b)? Prints one JSON line.

Runs in the voice project's environment, as Kokoro does: `mps` means PyTorch
reached Metal and computed on it; `cpu` means it could not.
"""

import json
import math

import torch


def main() -> None:
    result = {"device": "cpu", "torch": torch.__version__}
    if torch.backends.mps.is_available():
        value = float((torch.ones(4, device="mps") * 2).sum().item())
        if math.isclose(value, 8.0):
            result["device"] = "mps"
    print(json.dumps(result))


if __name__ == "__main__":
    main()
