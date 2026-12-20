"""Runner authoring uses the configured local Ollama service."""
import os

from .author import local_model


def generate(model, instruction, context, timeout):
    if context.get("personal_local"):
        return local_model(model, instruction, context, timeout)
    if context.get("key_id") and (os.getenv("AUTO_PM_OPENCODE") or os.getenv("AUTO_PM_IAM_OPENCODE") == "1"):
        raise ValueError("OpenCode is local-only. Choose a native Ollama model for this agent.")
    if os.getenv("AUTO_PM_OPENCODE"):
        raise ValueError("OpenCode delegation is disabled by the local-only inference policy")
    return local_model(model, instruction, context, timeout)
