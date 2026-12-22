"""P0-01: prove the GPU backends work (MLX on Metal, PyTorch on MPS) or CPU on Linux."""
import json
import platform
import time

result = {"machine": platform.machine(), "system": platform.system()}
try:
    import mlx.core as mx

    t = time.perf_counter()
    a = mx.random.normal((2048, 2048))
    mx.eval(a @ a)
    result["mlx"] = {"version": mx.__version__, "device": str(mx.default_device()), "ms": round((time.perf_counter() - t) * 1000)}
except Exception as e:  # MLX is macOS-only
    result["mlx"] = {"error": type(e).__name__}

import torch

device = "mps" if torch.backends.mps.is_available() else "cpu"
t = time.perf_counter()
x = torch.randn(2048, 2048, device=device)
(x @ x).sum().item()
result["torch"] = {"version": torch.__version__, "device": device, "ms": round((time.perf_counter() - t) * 1000)}
print(json.dumps(result))
