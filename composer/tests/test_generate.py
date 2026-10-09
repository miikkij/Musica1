import copy
import json
import random
from pathlib import Path
from unittest.mock import MagicMock, patch

import httpx
import pytest
from gradio_client.exceptions import AppError

from composer.server.services import gradio_proxy as gp
from composer.tests.conftest import create_test_wav

V14_API = json.loads((Path(__file__).parent / "fixtures" / "gradio_v14_generate_api.json").read_text(encoding="utf-8"))

LEGACY_NAMES = [
    "prompt", "negative_prompt", "bars", "bpm", "note", "scale", "cfg_scale", "steps", "preview_every",
    "seed", "sampler_type", "sigma_min", "sigma_max", "cfg_rescale", "use_init", "init_audio", "init_noise_level",
]


def legacy_api():
    """Pre-v1.4 signature: generate_cond exposed directly, with real parameter names."""
    params = [
        {"parameter_name": n, "label": None, "parameter_has_default": n != "prompt", "parameter_default": None,
         "python_type": {"type": "bool" if n == "use_init" else "float" if n in ("cfg_scale", "steps") else "str"},
         "component": "Textbox"}
        for n in LEGACY_NAMES
    ]
    return {"named_endpoints": {"/generate": {"parameters": params, "returns": []}}}


@pytest.fixture(autouse=True)
def fresh_proxy():
    gp.reset_client()
    yield
    gp.reset_client()


@pytest.fixture
def generated(tmp_generations):
    (tmp_generations / "Loops").mkdir()
    wav = tmp_generations / "Loops" / "20261009_rhodes_abc.wav"
    create_test_wav(wav, duration_s=0.5)
    (tmp_generations / "Loops" / "20261009_rhodes_abc_basic_pitch.mid").write_bytes(b"MThd")
    return wav


def mock_client(api=None, result=None):
    client = MagicMock()
    client.view_api.return_value = copy.deepcopy(api or V14_API)
    client.predict.return_value = result if result is not None else (
        {"path": "C:/Temp/gradio/x/20261009_rhodes_abc.wav", "orig_name": "20261009_rhodes_abc.wav"}, [], None, None)
    return client


def args_by_name(schema, args):
    return {s.name: args[s.index] for s in schema}


# ── Schema mapping ───────────────────────────────────────────────────────────

def test_v14_schema_maps_all_25_params():
    schema = gp.parse_schema(V14_API)
    assert [s.name for s in sorted(schema, key=lambda s: s.index)] == gp.V14_LAYOUT


def test_shuffled_labeled_params_map_by_label_not_position():
    api = copy.deepcopy(V14_API)
    params = api["named_endpoints"]["/generate"]["parameters"]
    head, rest = params[:2], params[2:]  # prompts are unlabeled: they stay put
    random.Random(1).shuffle(rest)
    api["named_endpoints"]["/generate"]["parameters"] = head + rest
    schema = gp.parse_schema(api)
    args, _ = gp.build_args(schema, {"prompt": "p", "bpm": 140, "steps": 33, "sampler_type": "k-heun"})
    assert args[[p.get("label") for p in head + rest].index("BPM")] == 140
    assert args[[p.get("label") for p in head + rest].index("Steps")] == 33.0
    assert args[[p.get("label") for p in head + rest].index("Sampler type")] == "k-heun"


def test_legacy_schema_uses_real_names():
    schema = gp.parse_schema(legacy_api())
    names = {s.name for s in schema}
    assert "init_audio_checkbox" in names and "init_audio_input" in names and "generate_midi" not in names


def test_unrecognised_signature_refuses_to_guess():
    api = copy.deepcopy(V14_API)
    api["named_endpoints"]["/generate"]["parameters"].append(
        {"parameter_name": "param_25", "label": "Mystery", "python_type": {"type": "str"}})
    with pytest.raises(gp.GenerationError, match="Unrecognised"):
        gp.parse_schema(api)


def test_missing_params_get_defaults_and_types():
    schema = gp.parse_schema(V14_API)
    args, ignored = gp.build_args(schema, {"prompt": "drums"})
    named = args_by_name(schema, args)
    assert ignored == []
    assert named["prompt"] == "drums"
    assert named["bars"] == 4 and isinstance(named["bars"], int)   # numeric dropdowns go as int
    assert named["bpm"] == 120 and isinstance(named["bpm"], int)
    assert named["seed"] == "-1"                                    # Textbox
    assert named["steps"] == 100 and isinstance(named["steps"], int)  # k-diffusion needs int steps
    assert named["sample_type_loop"] is True and named["sample_type_oneshot"] is False
    assert named["generate_midi"] is True and named["generate_spectrogram"] is False
    assert named["init_audio_input"] is None
    assert named["oneshot_octave"] == "4"                           # Gradio's own default


def test_unknown_params_rejected():
    schema = gp.parse_schema(V14_API)
    with pytest.raises(gp.GenerationInputError, match="bogus"):
        gp.build_args(schema, {"prompt": "x", "bogus": 1})


def test_unsupported_bpm_rejected_with_choices():
    schema = gp.parse_schema(V14_API)
    with pytest.raises(gp.GenerationInputError, match="128"):
        gp.build_args(schema, {"prompt": "x", "bpm": 125})


def test_v14_only_params_ignored_on_legacy_server():
    schema = gp.parse_schema(legacy_api())
    _, ignored = gp.build_args(schema, {"prompt": "x", "generate_midi": True})
    assert ignored == ["generate_midi"]


# ── Route behaviour ──────────────────────────────────────────────────────────

def test_generate_returns_contract_paths(client, generated):
    mc = mock_client()
    with patch.object(gp, "Client", return_value=mc):
        resp = client.post("/api/generate", json={"prompt": "test drums", "bars": 4, "bpm": 120,
                                                  "key": "D# major", "steps": 10})
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["status"] == "ok"
    assert data["filename"] == "Loops/20261009_rhodes_abc.wav"
    assert data["midi"] == "Loops/20261009_rhodes_abc_basic_pitch.mid"
    assert Path(data["audio_path"]) == generated.resolve()
    schema = gp.parse_schema(V14_API)
    named = args_by_name(schema, mc.predict.call_args.args)
    assert named["note"] == "D#" and named["scale"] == "major" and named["steps"] == 10.0
    assert mc.predict.call_args.kwargs["api_name"] == "/generate"


def test_client_is_cached_between_calls(client, generated):
    with patch.object(gp, "Client", return_value=mock_client()) as MockClient:
        for _ in range(3):
            assert client.post("/api/generate", json={"prompt": "x"}).status_code == 200
    assert MockClient.call_count == 1


def test_client_recreated_after_connection_error(client, generated):
    dead, alive = mock_client(), mock_client()
    dead.predict.side_effect = httpx.ConnectError("refused")
    with patch.object(gp, "Client", side_effect=[dead, alive]) as MockClient:
        resp = client.post("/api/generate", json={"prompt": "x"})
    assert resp.status_code == 200
    assert MockClient.call_count == 2


def test_generate_handles_connection_error(client):
    with patch.object(gp, "Client", side_effect=ConnectionError("Connection refused")):
        resp = client.post("/api/generate", json={"prompt": "test", "bars": 4, "bpm": 120, "key": "C minor"})
    assert resp.status_code == 502
    assert "7860" in resp.json()["detail"]


def test_generate_app_error_is_502(client, generated):
    mc = mock_client()
    mc.predict.side_effect = AppError("CUDA out of memory")
    with patch.object(gp, "Client", return_value=mc):
        resp = client.post("/api/generate", json={"prompt": "test"})
    assert resp.status_code == 502
    assert "CUDA out of memory" in resp.json()["detail"]


def test_generate_bad_value_is_422(client, generated):
    with patch.object(gp, "Client", return_value=mock_client()):
        resp = client.post("/api/generate", json={"prompt": "test", "bpm": 125})
    assert resp.status_code == 422
    assert "allowed" in resp.json()["detail"]


def test_generate_unknown_field_is_422(client):
    resp = client.post("/api/generate", json={"prompt": "test", "bogus": True})
    assert resp.status_code == 422


def test_generated_file_outside_generations_is_502(client, tmp_generations):
    with patch.object(gp, "Client", return_value=mock_client()):
        resp = client.post("/api/generate", json={"prompt": "test"})
    assert resp.status_code == 502
    assert "not found" in resp.json()["detail"]


def test_submit_generation_job(tmp_generations, generated):
    mc = mock_client()
    job = MagicMock()
    job.result.return_value = ({"orig_name": "20261009_rhodes_abc.wav"}, [], None, None)
    mc.submit.return_value = job
    with patch.object(gp, "Client", return_value=mc):
        handle = gp.submit_generation(prompt="x", oneshot_note_name="A")
    assert handle.result()["filename"] == "Loops/20261009_rhodes_abc.wav"
    handle.cancel()
    job.cancel.assert_called_once()
