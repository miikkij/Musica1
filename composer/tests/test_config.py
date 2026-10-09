import importlib


def _reload_config(monkeypatch, tmp_path, **env):
    for key in ("MUSICA1_GENERATIONS_DIR", "MUSICA1_PROJECTS_DIR", "MUSICA1_GRADIO_URL", "MUSICA1_GRADIO_AUTH"):
        monkeypatch.delenv(key, raising=False)
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    import composer.server.config as config_module
    return importlib.reload(config_module)


def test_env_overrides_dirs_and_gradio(monkeypatch, tmp_path):
    gen = tmp_path / "gen"
    proj = tmp_path / "proj"
    try:
        cfg = _reload_config(
            monkeypatch, tmp_path,
            MUSICA1_GENERATIONS_DIR=str(gen),
            MUSICA1_PROJECTS_DIR=str(proj),
            MUSICA1_GRADIO_URL="http://example.test:9999",
            MUSICA1_GRADIO_AUTH="user:secret",
        )
        assert cfg.GENERATIONS_DIR == gen
        assert cfg.PROJECTS_DIR == proj
        assert proj.exists()
        assert cfg.GRADIO_URL == "http://example.test:9999"
        assert cfg.GRADIO_AUTH == ("user", "secret")
    finally:
        monkeypatch.undo()
        import composer.server.config as config_module
        importlib.reload(config_module)


def test_defaults_without_env(monkeypatch, tmp_path):
    try:
        cfg = _reload_config(monkeypatch, tmp_path)
        assert cfg.GENERATIONS_DIR == cfg.ROOT_DIR / "generations"
        assert cfg.GRADIO_URL.startswith("http")
        assert cfg.GRADIO_AUTH is None
    finally:
        monkeypatch.undo()
        import composer.server.config as config_module
        importlib.reload(config_module)
