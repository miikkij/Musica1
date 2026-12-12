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


def test_untrusted_ckpt_is_refused_before_unpickling(repo):
    evil = repo / "models" / "x" / "evil.ckpt"
    evil.parent.mkdir(parents=True)
    evil.write_bytes(b"not even read")
    with pytest.raises(RuntimeError, match="Refusing to load"):
        load_ckpt_state_dict(str(evil))
