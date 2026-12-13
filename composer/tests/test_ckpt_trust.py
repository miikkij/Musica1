"""Which pickled .ckpt models may be loaded (stable_audio_tools.models.utils._trusted_ckpt)."""
import json

import pytest

pytest.importorskip("torch")  # CI installs without torch

from stable_audio_tools.models.utils import _trusted_ckpt, load_ckpt_state_dict  # noqa: E402


@pytest.fixture
def repo(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("MUSICA1_TRUST_CKPT", raising=False)
    (tmp_path / "config.json").write_text(json.dumps({
        "models_directory": "models",
        "hffs": [{"path": "models", "options": ["RoyalCities/Foundation-1", "adlb/Audialab_EDM_Elements"]}],
    }), encoding="utf-8")
    return tmp_path


def test_only_files_from_configured_repos_are_trusted(repo, monkeypatch):
    assert _trusted_ckpt("models/adlb-Audialab_EDM_Elements/model.ckpt")
    assert _trusted_ckpt("models/RoyalCities-Foundation-1/sub/x.ckpt")
    assert not _trusted_ckpt("models/someone-finetune/model.ckpt")
    assert not _trusted_ckpt("models/adlb-Audialab_EDM_Elements/../evil.ckpt")
    assert not _trusted_ckpt("models/adlb-Audialab_EDM_Elements_evil/model.ckpt")  # prefix lookalike
    monkeypatch.setenv("MUSICA1_TRUST_CKPT", "1")
    assert _trusted_ckpt("anywhere/model.ckpt")


class Payload:
    """Not a tensor: needs a full unpickle (as a malicious .ckpt would)."""
    def __reduce__(self):
        return (dict, ())


def test_untrusted_weights_only_ckpt_loads(repo):
    import torch
    path = repo / "models" / "someone-finetune" / "model.ckpt"
    path.parent.mkdir(parents=True)
    torch.save({"state_dict": {"w": torch.ones(2)}}, path)
    assert torch.equal(load_ckpt_state_dict(str(path))["w"], torch.ones(2))


def test_untrusted_ckpt_needing_code_is_refused(repo):
    import torch
    path = repo / "models" / "x" / "evil.ckpt"
    path.parent.mkdir(parents=True)
    torch.save({"state_dict": {}, "extra": Payload()}, path)
    with pytest.raises(RuntimeError, match="Refusing to load"):
        load_ckpt_state_dict(str(path))


def test_trusted_ckpt_needing_code_still_loads(repo):
    import torch
    path = repo / "models" / "adlb-Audialab_EDM_Elements" / "model.ckpt"
    path.parent.mkdir(parents=True)
    torch.save({"state_dict": {"w": torch.zeros(1)}, "extra": Payload()}, path)
    assert "w" in load_ckpt_state_dict(str(path))


def test_old_torch_refuses_untrusted_before_unpickling(repo, monkeypatch):
    from stable_audio_tools.models import utils
    monkeypatch.setattr(utils, "_weights_only_is_safe", lambda: False)
    evil = repo / "models" / "x" / "evil.ckpt"
    evil.parent.mkdir(parents=True)
    evil.write_bytes(b"not even read")
    with pytest.raises(RuntimeError, match="Refusing to load"):
        load_ckpt_state_dict(str(evil))
