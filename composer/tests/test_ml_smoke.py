"""Nightly smoke of the ML stack (--run-slow): what pytest without models can't see.

The transformers/torch pairing breaks only when a model loads (5.19+ calls
torch.accelerator, which torch 2.5.1 lacks), so this loads a tiny T5 through the same
conditioner class Foundation-1 uses, on CPU, and imports the Gradio interface.

The tiny T5 is made here and saved as safetensors (like t5-base's weights): the tiny test
repos on the Hub only ship pytorch_model.bin, which transformers refuses on torch < 2.6.
Only its tokenizer (a few hundred kB) is downloaded.
"""
import pytest

TOKENIZER_REPO = "hf-internal-testing/tiny-random-T5Model"


@pytest.mark.slow
def test_t5_conditioner_loads_and_encodes(monkeypatch, tmp_path):
    torch = pytest.importorskip("torch")
    from transformers import AutoTokenizer, T5Config, T5EncoderModel

    from stable_audio_tools.models import conditioners

    tiny = str(tmp_path / "tiny-t5")
    tokenizer = AutoTokenizer.from_pretrained(TOKENIZER_REPO)
    tokenizer.save_pretrained(tiny)
    cfg = T5Config(vocab_size=len(tokenizer), d_model=32, d_kv=8, d_ff=64, num_layers=2, num_heads=4)
    T5EncoderModel(cfg).save_pretrained(tiny)  # safetensors

    monkeypatch.setattr(conditioners.T5Conditioner, "T5_MODELS", [*conditioners.T5Conditioner.T5_MODELS, tiny])
    monkeypatch.setitem(conditioners.T5Conditioner.T5_MODEL_DIMS, tiny, 32)
    cond = conditioners.T5Conditioner(output_dim=32, t5_model_name=tiny, max_length=16)
    cond.__dict__["model"] = cond.model.float()  # fp16 matmuls are a GPU thing; the load path is what's tested
    embeddings, mask = cond(["Rhodes Piano, Warm"], device="cpu")
    assert embeddings.shape[:2] == (1, 16)
    assert mask.dtype == torch.bool and bool(mask[0, 0])


@pytest.mark.slow
def test_gradio_interface_imports():
    pytest.importorskip("torch")
    import stable_audio_tools.interface.gradio as ui
    assert hasattr(ui, "create_ui")
