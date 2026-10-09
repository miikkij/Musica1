# Musica1: nykytila ja seuraava taso (raportti 2026-10-09)

Edellinen kehitys päättyi 21.3.2026 (`f2a5ad2`). Raportti perustuu kolmeen asiaan: koko koodikannan auditointiin (testit, build, upstream-mergen kuivaharjoitus, oikeat HTTP-pyynnöt TestClientilla) ja kahteen web-tutkimukseen (AI-musiikkimallit sekä selain-DAW-tekniikka). Versiot tarkistettiin PyPI:stä ja npm:stä 9.10.2026.

Toteutusta varten on neljä sessiopromptia kansiossa `docs/superpowers/plans/2026-10-09-session-*.md` (ajojärjestys lopussa).

---

## 1. Tiivistelmä

**Kolme kriittistä löydöstä, jotka pitää korjata ennen uusia ominaisuuksia:**

1. **Projektin tallennus ei tallenna aikajanaa.** `saveProjectUI` lähettää `projectState`-olion, jossa ei ole raitoja (`composer/src/project.js:13`). Lataus ei kutsu `restoreState`a (`project.js:49-53`). Ainoassa levyllä olevassa projektissa (`projects/my-project.json`) ei ole yhtään raitaa. Tällä hetkellä vain localStoragen autosave pitää työn tallessa, ja sekin poistaa pysyvästi klipit, joita se ei pysty lataamaan.
2. **Backendissä on path traversal.** `GET /api/clips/..%5Cconfig.json` ja `GET /api/clips/C:%5CWindows%5Cwin.ini` palauttivat tiedostot (vahvistettu). Sama ongelma on reiteissä project, bpm, stretch, loop ja export. `PUT /api/project/{name}` pystyy kirjoittamaan `.json`-tiedoston minne tahansa. Palvelin kuuntelee vain osoitetta 127.0.0.1, joten riski koskee saman koneen prosesseja.
3. **Upstream-päivitys rikkoo generoinnin.** RoyalCities julkaisi 8.9.2026 version v1.4 (+16 000 riviä). Siinä `/generate`-API:n parametrien määrä kasvaa 17:stä 25:een, joten `gradio_proxy.py`:n positionaalinen kutsu menee ristiin. Uudet WAVit tallentuvat alikansioihin (`generations/Loops/`, `One_Shots/`, `Batch_Generation/`), joita Composer ei näe. Lisäksi upstreamin oma commit ei käynnisty, koska `keybed_exporter/__init__.py` puuttuu (ImportError vahvistettu).

**Kolme suurta mahdollisuutta, jotka ovat tulleet saataville maaliskuun jälkeen:**

1. **RC-stable-audio-tools v1.4 ja Foundation-1.2** (syyskuu 2026): batch-generointi, one-shotit, keybedit DecentSampler/SFZ-exporttiin (enintään 3 kerrosta), MIDI-ulostulo, sekä uudet Foundation-1.2 Samples- ja Keybeds-checkpointit (noin 7–8 GB VRAM).
2. **ACE-Step 1.5** (tammi–huhtikuu 2026, **MIT**, Windows-tuki, alle 8 GB VRAM): kokonaiset kappaleet lyriikoineen, eksplisiittiset `bpm`/`keyscale`-parametrit, **repaint** (aikaikkunan uudelleengenerointi), **lego** (uusi soitin olemassa olevan audion päälle), **extract** (stemmin eristys) ja **complete** (taustan rakentaminen yhden osan ympärille). Sillä on REST-API, eli se on luonteva toinen generointibackend.
3. **Stable Audio 3** (20.5.2026, avoimet painot Small ja Medium): inpainting, continuation ja virallinen LoRA-koulutus (noin 6 GB). Riskinä on, että Medium vaatii Flash Attention 2:n, jolle ei ole virallista Windows-tukea. Siksi se kannattaa ottaa kokeiluksi feature flagin taakse.

Lisäksi kypsää ja helposti integroitavaa audio-työkalua: stemmien erottelu (audio-separator ja BS-RoFormer), beat- ja downbeat-tunnistus (beat_this), sävellajin tunnistus, Signalsmith Stretch (MIT, sekä WASM että Python) librosan phase vocoderin tilalle, sekä LUFS-normalisointi.

---

## 2. Nykytila (auditointi)

### 2.1 Build, testit ja ympäristö

| Asia | Tila |
|---|---|
| `uv run pytest composer/tests/` | **23 ok, 3 fail.** `test_export.py` käyttää vanhaa klippiformaattia (`file`/`startBar`), kun koodi käyttää `filename`/`startTime`. Testit ovat vanhentuneet, koodi on ajan tasalla. |
| `npm run build` | OK (Vite 8.0.1, 50,9 kB) |
| Python / torch | 3.10.0, torch 2.5.1+cu121, CUDA ok |
| gradio / gradio_client / fastapi | 6.9.0 / 2.3.0 / 0.135.1 (uusimmat: 6.30.0 / 2.7.2 / 0.143.0) |
| Riippuvuuksien hallinta | **uv ei oikeasti hallitse niitä.** `pyproject.toml`:ssa ei ole `[project]`-taulua ja `uv.lock` on tyhjä. fastapi, uvicorn, soundfile, pytest ja httpx eivät ole määriteltyinä missään. `scipy==1.8.1` toimii vain Python 3.10:llä, mutta setup sallii minkä tahansa version ≥3.10. `librosa<=0.10` hajoaa, jos setuptools on ≥81. |
| Frontend-testit | Ei yhtään. `package.json`:n `test`-skripti vain epäonnistuu (exit 1). |

### 2.2 CLAUDE.md:n "Known Limitations" tarkistettuna

| Rajoitus | Tila nyt |
|---|---|
| Loop-extend snappaa kokonaisiin looppeihin | **Korjattu** (vapaa pituus) |
| Klippiä ei voi raahata raitojen välillä | **Korjattu** (`engine.js:1058-1063`) |
| Valitun alueen looppisoitto puuttuu | **Edelleen totta.** Handlerit ovat tyhjiä (`main.js:142-144`, `221-223`). |
| localStorage-palautus voi epäonnistua | **Pahentunut.** Puuttuvat klipit pudotetaan hiljaa, ja kolmen sekunnin autosave ylikirjoittaa tilan pysyvästi. |
| Ei undo/redo-toimintoa | Edelleen totta |

### 2.3 Muut viat ja tekninen velka

**Frontend**
- Generoinnin virhe näkyy onnistumisena. Backend palauttaa HTTP 200 ja `{status:"error"}`, ja UI näyttää "Done" (`generate.py:47-51`, `sidebar.js:646`).
- Alempia raitoja ei luultavasti saa näkyviin, koska canvasin korkeus ei kasva sisällön mukana eikä pystyskrollia ole (`engine.js:1217`). Tämä pitää vielä varmistaa selaimessa.
- Mute, solo ja volume eivät vaikuta kesken soiton, vaan vasta kun soitto aloitetaan uudelleen.
- Soitto ei pysähdy kappaleen loppuun. Panorointia, efektejä ja metronomia ei ole.
- Soitto ja export käsittelevät automaatiota eri tavalla. Soitossa automaatio korvaa raidan volyymin, exportissa ne kerrotaan keskenään, ja export lisäksi normalisoi aina -1 dBFS:ään.
- Dekoodattujen AudioBufferien välimuistia ei vapauteta koskaan.
- Kuollutta koodia: `timeline.js` ja `transport.js` sekä npm-paketit `tone` ja `waveform-playlist`. Endpointeille `/api/bpm`, `/api/stretch` ja `/api/loop` ei ole käyttöliittymää.
- `removeTrack` on olemassa, mutta käyttöliittymässä ei ole raidan poistoa.

**Backend**
- Exportin automaatio on O(n²), koska se liimaa 50 ms:n paloja peräkkäin. 120 sekunnin klippi vie 4,25 s.
- MP3-export ei tarkista, onko ffmpeg asennettu.
- `gradio_proxy` luo uuden clientin joka pyynnöllä, URL on kovakoodattu, eikä auth välity.

**"Send to Composer" ei toimi lainkaan:**
- JavaScript lähettää tiedostonimen JSON-bodyssä, mutta reitti lukee sen query-parametrista.
- Jonoa (`_notify_queue`) ei lue mikään.
- CORS sallii vain osoitteen `localhost`, ei `127.0.0.1`:tä.

**Käynnistys**
- `start.bat` rakentaa frontendin vain, jos `dist/` puuttuu, joten se tarjoilee vanhaa buildia. Se ei myöskään aja `npm install`ia, ja se odottaa kiinteät 5 sekuntia.

### 2.4 Upstream v1.4: mitä tulee ja mikä hajoaa

- **Merge-konfliktit** (`git merge-tree`): vain `README.md` ja `gradio.py`. `gradio.py`:ssä on yksi hunk, jossa meidän "Send to Composer" -handlerimme ja upstreamin uusi `_load_main_model` osuvat samaan kohtaan. Ratkaisu on pitää molemmat.
- **Uutta:** One Shot -tila, Keybed-generointi ja DecentSampler/SFZ-export, Layered Keybeds, Batch Generation -välilehti, MIDI- ja spektrogrammiulostulo sekä mallikohtaiset prompt builderit.
- **Uudet `/generate`-parametrit (25 kpl):** `prompt, negative_prompt, bars, bpm, note, scale, sample_type_loop, sample_type_oneshot, oneshot_note_name, oneshot_octave, wetdry_dry, wetdry_wet, cfg_scale, steps, preview_every, seed, sampler_type, sigma_min, sigma_max, cfg_rescale, init_audio_checkbox, init_audio_input, init_noise_level, generate_midi, generate_spectrogram`
- **Upstreamin `setup.py`:** `gradio==6.5.1`, `transformers==5.0.0`, `basic_pitch==0.4.0`, `setuptools<81`.
- **Upstreamin bugi:** `stable_audio_tools/interface/keybed_exporter/__init__.py` puuttuu. Korjaukseksi riittää, että tiedostossa on rivi `from .exporter import export_keybed_run`.

---

## 3. Mitä on tullut saataville (web-tutkimus)

### 3.1 Generointimallit

| Malli | Julkaistu | Lisenssi | VRAM | Windows | Merkitys Musica1:lle |
|---|---|---|---|---|---|
| **Foundation-1.2 Samples/Keybeds** (RoyalCities) | syyskuu 2026 | Stability Community | noin 7–8 GB | Kyllä | Suora päivitys nykyiseen malliin. Paremmat loopit, one-shotit ja yhtenäinen sointi koskettimistossa. |
| **ACE-Step 1.5** (2B turbo, XL 4B) | tammi–huhtikuu 2026 | **MIT** | alle 8 GB (XL noin 20 GB) | Kyllä, virallisesti | Kokonaiset kappaleet, BPM- ja sävellajiparametrit, repaint, lego, extract ja complete, LoRA-koulutus, REST-API portissa 8001. **Paras uusi backend.** |
| **Stable Audio 3** Small ja Medium | 20.5.2026 | Stability Community (gated), T5Gemma | Small toimii CPU:lla, Medium noin 5–6,5 GB | Medium vaatii FA2:n, Windows-tuki epävarma | Inpainting, continuation, enintään 380 s, LoRA:t. BPM vain promptissa, joten loopeissa Foundation on parempi. |
| HeartMuLa 3B | tammi–syyskuu 2026 | Apache-2.0 | ei tiedossa | ei tiedossa | Pelkkä CLI, referenssiaudio vasta TODO-listalla. Seurataan. |
| SongGeneration 2 (Tencent) | maaliskuu 2026 | oma lisenssi | 10–22 GB (lähteet ristiriitaisia) | ei varmistettu | Ei nyt. |
| YuE2 | syyskuu 2026 | CC-BY-NC | noin 24 GB | CUDA | Lisenssi estää kaupallisen käytön. Ei nyt. |
| Magenta RealTime 2 | kesäkuu 2026 | Apache / CC-BY | | Mac/MLX | Ei Windows-tukea. |

Kilpaileva projekti **StableDAW / "theDAW"** (GANTASMO, MIT, kesäkuu 2026) on SA3:n päälle rakennettu selain-DAW, jossa on inpainting, LoRA-koulutus, step sequencer ja piano roll. Se kannattaa käydä läpi ideoiden takia.

### 3.2 Audio-työkalut

- **Stemmien erottelu:** `audio-separator[gpu]` (MIT) tarjoaa BS-RoFormerin ja MelBand-RoFormerin (vokaalien SDR noin 12,5–12,9) sekä Demucs htdemucs_ft:n yhden Python-API:n kautta. Demucsia ylläpidetään forkissa (4.1.0, heinäkuu 2026).
- **Beat ja downbeat:** `beat-this` (CPJKU, MIT, toimii CUDA:lla) korvaa madmomin ja on parempi kuin librosan beat-tracker.
- **Sävellaji:** S-KEY (Deezer) tai Essentian KeyExtractor `edma`-profiililla.
- **Time-stretch ja pitch-shift:** **Signalsmith Stretch** (MIT). Python-paketti `python-stretch` sopii backendiin ja virallinen WASM/AudioWorklet-paketti selaimeen reaaliaikaiseen käyttöön. Rubber Band on GPL. Kumpikin on selvästi parempi kuin librosan phase vocoder.
- **Masterointi:** pyloudnorm LUFS-tasoihin ja pedalboardin limiter (pedalboard on jo riippuvuus). Matchering on GPL, joten se olisi vain valinnainen.
- **Audio→MIDI:** Basic Pitch on yhä oletus, ja upstream v1.4 tuottaa jo MIDIä.

### 3.3 Alusta ja DAW-tekniikka

- **Gradio 6.30** (7.0:aa ei ole). Ei rikkovia muutoksia meidän `js=`-käyttöömme. Versiosta 6.18 alkaen `js` ajetaan myös silloin, kun `fn` on annettu, joten tämä pitää tarkistaa. `gradio_client` 2.x: `AppError` periytyy nyt `Exception`ista eikä `ValueError`ista, ja `submit()` palauttaa Job-olion, jolta saa `status()`-tiedot (jono ja eta) sekä `cancel()`in. Gradiossa on sisäänrakennettu MCP-palvelin (`launch(mcp_server=True)`).
- **FastAPI 0.143:** natiivi SSE/JSONL-striimaus (generoinnin edistymiselle) ja `app.frontend()` static-mountin tilalle (ei tarkistettu syvällisesti).
- **Vite 8.3.x**, **Vitest 5.0** (vaatii Node ≥22.12, meillä on 24), **Playwright 1.64**.
- **Undo/redo:** komento- tai snapshot-historia, johon tallennetaan vain dokumenttimalli. Yksi raahauseleen pitää olla yksi historiamerkintä. Immerin `produceWithPatches` on vaihtoehto.
- **Export selaimessa:** `OfflineAudioContext`, jossa on sama graafi kuin live-soitossa, joten export vastaa täsmälleen kuultua. Selaimessa ei ole natiivia MP3-enkooderia, joten MP3 kannattaa pitää backendissä tai käyttää Mediabunnyä ja LAME-WASMia.
- **Aaltomuodot:** peak-arvot kannattaa laskea valmiiksi monella resoluutiolla backendissä numpyllä ja välimuistittaa. Piirto offscreen-canvasiin.
- **Referenssi:** openDAW (André Michelle, AGPL, joten vain ideoiksi). Desktop-paketointiin pywebview on helpoin ja Tauri 2 pythonin sivuprosessilla järeämpi.

### 3.4 Trendi: agenttinen tuotanto

DAW-MCP-palvelimia on olemassa (REAPER, Ableton, Bitwig), mutta yksikään avoin projekti ei sovita kokonaista kappaletta generoidusta audiosta agenttina. Musica1:llä on jo kaikki osat: generointi, projektin JSON, stretch, loop ja export. **"AI Producer" -MCP-palvelin Composer-API:n päälle** olisi erottuva ominaisuus. Se vaatii ensin undo-järjestelmän ja vakaan projektiformaatin.

---

## 4. Ehdotukset ja tiekartta

### Aalto 1: perusta kuntoon (sessiot 1 ja 2 rinnakkain)

| # | Ehdotus | Arvo | Työ | Sessio |
|---|---|---|---|---|
| 1 | Path traversal -korjaus (`safe_join`) ja projektinimen validointi | Kriittinen | S | 1 |
| 2 | Upstream v1.4 -merge, `__init__.py`-korjaus ja nimetyt parametrit `gradio_proxy`yn | Kriittinen | M | 1 |
| 3 | Rekursiivinen klippilistaus (Loops/, One_Shots/, Batch_Generation/) | Kriittinen | S | 1 |
| 4 | Toimiva Send to Composer ja SSE-tapahtumakanava | Korkea | S | 1 |
| 5 | Oikea `[project]`-taulu ja `uv.lock`, Python 3.10 -pinnaus, setuptools<81 | Korkea | S–M | 1 |
| 6 | Exportin numpy-gainkäyrä, valinnainen normalisointi ja ffmpeg-tarkistus | Keskitaso | S | 1 |
| 7 | Projektiformaatti v2: tallennus ja lataus oikeasti toimiviksi, migraatio, puuttuvat klipit paikkamerkeiksi | Kriittinen | M | 2 |
| 8 | Undo/redo | Korkea | M | 2 |
| 9 | Mikseri: pan, live mute/solo/volume ja master | Korkea | S | 2 |
| 10 | Valitun alueen looppi, auto-stop ja metronomi | Korkea | S–M | 2 |
| 11 | Pystyskrolli, raidan poisto ja välimuistin LRU | Keskitaso | S | 2 |
| 12 | Vitest ja Playwright-savutesti | Korkea | M | 2 |

### Aalto 2: seuraava taso (sessiot 3 ja 4 rinnakkain aallon 1 jälkeen)

| # | Ehdotus | Arvo | Työ | Sessio |
|---|---|---|---|---|
| 13 | Analyysi: beat_this (BPM ja downbeatit) ja sävellaji, näkyvät klipin badgeina | Korkea | S | 3 |
| 14 | Stemmien erottelu klipistä (BS-RoFormer tai htdemucs), stemmit uusille raidoille kohdistettuina | Korkea | S–M | 3 |
| 15 | Signalsmith Stretch: tempon sovitus ja transponointi korkealla laadulla | Korkea | S–M | 3 |
| 16 | Valmiiksi lasketut peak-arvot ja nopeampi piirto | Keskitaso | M | 3 |
| 17 | LUFS-tavoite ja limiter exporttiin | Keskitaso | S | 3 |
| 18 | Generaattoriabstraktio, työjono, SSE-edistyminen ja peruutus | Korkea | M | 4 |
| 19 | Upstreamin uudet tilat Composerissa: One-shot, Variations ×N ja MIDI | Korkea | S–M | 4 |
| 20 | ACE-Step 1.5 -backend: kokonainen kappale, repaint, extend ja lego aikajanalta | Erittäin korkea | M–L | 4 |
| 21 | Foundation-1.2-mallit `config.json`:iin | Korkea | S | 4 |
| 22 | SA3-kokeilu feature flagin takana (FA2:n Windows-tuki ensin varmistettava) | Keskitaso | M | 4 |

### Aalto 3: myöhemmin (ei vielä promptia)

- **AI Producer -MCP-palvelin** Composer-API:n päälle (listaa, generoi, sijoita, stretchaa, miksaa ja exporttaa). Edellyttää aallon 1 undo-järjestelmää ja projektiformaattia v2.
- LoRA-koulutus-UI (SA3:n virallinen trainer tai ACE-Stepin LoRA) omille sampleille.
- Reaaliaikainen time-stretch selaimessa (Signalsmith WASM AudioWorklet) ja raitakohtaiset efektit (EQ, kompressori ja reverb natiiveina nodeina).
- Piano roll ja MIDI-raidat (Basic Pitch ja upstreamin MIDI).
- Desktop-paketointi pywebview'llä.

---

## 5. Sessioiden väliset sopimukset

Näistä on sovittu, jotta rinnakkaiset sessiot eivät riitele keskenään. Jokainen sessioprompti viittaa tähän osioon.

1. **Klipin tunniste** on POSIX-muotoinen suhteellinen polku generations-kansion juuresta, esimerkiksi `Loops/foo.wav` tai `bar.wav` (vanhat juuritason nimet pysyvät kelvollisina). Backend tarjoilee klipit reitillä `GET /api/clips/{path:path}`, jonka takana on aina `safe_join`. Listaus palauttaa kentät `filename` (suhteellinen polku), `name`, `folder`, `duration`, `sampleRate` ja `modified`.
2. **Efektiivinen gain** on sama soitossa ja exportissa: `master × trackVolume × automation(t)`, mute ja solo huomioiden. Automaatiopisteet ovat kertoimia välillä 0..1, ja ilman pisteitä kerroin on 1. Panorointi on equal-power, kuten Web Audion StereoPannerNodessa. Exportin peak-normalisointi on oletuksena pois päältä.
3. **Projektiformaatti v2** (session 2 omistama, backend säilyttää sen skeemasta riippumattomana):
   ```json
   {"version":2,"name":"","bpm":120,"timeSignature":[4,4],"masterVolume":1,
    "loopRegion":null,"generationOpts":{},
    "tracks":[{"id":"","name":"","color":"","volume":1,"pan":0,"mute":false,"solo":false,
      "automation":[{"time":0,"value":1}],
      "clips":[{"id":"","filename":"Loops/x.wav","startTime":0,"offset":0,"duration":0,"loopCount":1,
                "meta":{}}]}]}
   ```
   Kenttään `meta` voi lisätä tietoja, kuten `bpm`, `key`, `source` ja `stemOf`. Tuntemattomat kentät säilytetään sellaisenaan.
4. **Tapahtumakanava:** session 1 tekemä `GET /api/events` (SSE) ja `composer/server/services/events.py` (`publish(event: dict)`). Tapahtumatyypit ovat `clip_added`, `clips_changed`, `job_progress`, `job_done` ja `job_error`. Session 4 työtapahtumat kulkevat samaa kanavaa.
5. **Raskaat ML-riippuvuudet** (audio-separator, beat-this, python-stretch, ACE-Step-client, SA3) ovat valinnaisia ryhmiä tiedostossa `pyproject.toml`. Ne importataan laiskasti, ja jos paketti puuttuu, endpoint palauttaa HTTP 501:n ja selkeän ohjeen.
6. **Git:** jokainen sessio työskentelee omassa worktreessaan ja haarassaan. Lopuksi se rebasettaa `main`in päälle, ajaa testit ja tekee `main`iin merge `--ff-only`. **Ei pusheja eikä tageja.**

## 6. Ajojärjestys

```
Aalto 1 (rinnakkain):   Sessio 1 (backend + upstream)   Sessio 2 (Composer-ydin)
                                 \                          /
                              molemmat mergattu mainiin
                                 /                          \
Aalto 2 (rinnakkain):   Sessio 3 (audioäly)            Sessio 4 (generointikeskus)
```

Käynnistys repon juuressa, kukin omassa terminaalissaan:

```
claude "Read docs/superpowers/plans/2026-10-09-session-1-backend-upstream.md and execute it end to end."
claude "Read docs/superpowers/plans/2026-10-09-session-2-composer-core.md and execute it end to end."
# kun 1 ja 2 ovat mainissa:
claude "Read docs/superpowers/plans/2026-10-09-session-3-audio-intelligence.md and execute it end to end."
claude "Read docs/superpowers/plans/2026-10-09-session-4-generation-hub.md and execute it end to end."
```

## 7. Lähteet (valikoima)

- RC-stable-audio-tools: https://github.com/RoyalCities/RC-stable-audio-tools (v1.4, 8.9.2026)
- Foundation-1: https://huggingface.co/RoyalCities/Foundation-1
- Stable Audio 3: https://stability.ai/news-updates/meet-stable-audio-3-the-model-family-built-for-artistic-experimentation-with-open-weight-models, https://github.com/Stability-AI/stable-audio-3
- ACE-Step 1.5: https://github.com/ACE-Step/ACE-Step-1.5 (arXiv 2602.00744)
- StableDAW: https://github.com/gantasmo/stabledaw
- audio-separator: https://github.com/nomadkaraoke/python-audio-separator
- beat_this: https://github.com/CPJKU/beat_this
- Signalsmith Stretch: https://www.npmjs.com/package/signalsmith-stretch
- Gradio 6 -migraatio: https://www.gradio.app/main/guides/gradio-6-migration-guide; Python client: https://www.gradio.app/guides/getting-started-with-the-python-client; MCP: https://www.gradio.app/guides/building-mcp-server-with-gradio
- FastAPI release notes: https://fastapi.tiangolo.com/release-notes/
- Vitest 5: https://vitest.dev/blog/vitest-5
- openDAW: https://github.com/andremichelle/openDAW
- Immer patches: https://immerjs.github.io/immer/patches

**Varmistamatta:** Foundation-1.2:n tarkka julkaisupäivä ja HF-tiedostonimet, SA3 Medium Windowsilla Flash Attention 2:n kanssa, SongGeneration 2:n lisenssi ja VRAM-tarve sekä FastAPI:n `app.frontend()`-yksityiskohdat. Sessiopromptit käskevät varmistamaan nämä ennen toteutusta.
