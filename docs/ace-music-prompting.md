# Writing song prompts for ACE Music V1 Flash

How to get full, varied songs out of ACE Music V1 Flash with Musica1. Checked 2026-12-25 against ACE Music
0.4.1 and its official docs; the measurements were made with 0.3.3. Each rule says where it comes from:
**[official]** the developer's docs or code, **[measured]** tried here, **[advice]** good practice, not tested.

- In the app: Generate panel, ACE Music Flash, **?** opens the same tips and the example library; the dice picks one.
- From a terminal, straight to MP3: `uv run python tools/songs.py` (its docstring lists the commands).
- With Claude Code: the skills `make-songs` and `explore-song-prompts` in `.claude/skills/`.
- The examples, tips and sources are one file: `composer/src/data/song-prompts.json`.

## What the model reads

The prompt (the *caption*) and the lyrics become one text, at most 4,096 characters **[official]**. From it the
model writes a **plan** (tempo, key, metre, length, its own version of the caption), then a **score** when
*Score first* is on, then the music. Everything follows the plan, so a song that went wrong usually went wrong
there: the `.abc` next to the WAV shows the key, tempo and form it chose.

**Section tags without sung words don't shape the music.** The language model writes the plan, the score and the
music, and it gets `[Instrumental]` in place of lyrics that hold only tags **[official: `prepare_user_prompt` in
`contract.py`, the same in 0.3.3 and 0.4.1]**. Only the last step, which renders the sound, still reads the tags, and
they change it very little **[measured]**, see below. The official guide and several community guides suggest a tag
list for instrumentals; write the form in the caption instead.

## The caption

About 350-550 characters of plain English, most important first **[official]**:

1. **Style**, as exact as you can: "liquid drum and bass", not "electronic".
2. **Voice**: gender, register, manner ("warm, raspy male tenor who starts close and ends in a full belt"), or "Instrumental".
3. **Instruments with a job.** "A round plucked bass carries the tune, muted guitar answers it, strings rise into the
   chorus" tells the model who leads, who fills the gaps and what grows. **[advice]**
4. **Mood**, in words you can hear.
5. **How it develops**: what opens, what enters, what drops out, what returns.
6. **Production**: era, room, width, warmth, how dry the voice is.

Name the sung language when it is not English **[official, Comfy docs]**. Describe the sound, never an artist, and
avoid contradictions: the plan settles them its own way **[official]**. There is no negative prompt; say what should
be there instead.

### Instrumentals

Leave the lyrics empty and tell the whole arc in the caption. It steers the form but doesn't guarantee it: in our test
the breakdown it asked for came in one take of three **[measured]**, so make several takes.

```text
Instrumental roots dub. A deep melodic bass and one-drop drums open alone, offbeat guitar and bubbling organ join,
then a melodica plays the theme. The middle drops to bass and drums in spring reverb, single guitar chords echo away,
and the full band returns with short horn answers. Warm analog tape, heavy low end.
```

### Songs

Keep the caption to the overall sound and put the arrangement in the section tags, one short note each **[official]**:

```text
[Verse 1 - Close Male Vocal, Piano Only]
Your coat is still behind the door

[Chorus - Heavier Backbeat, Tremolo Guitar]
So leave the porch light burning low

[Guitar Solo - Clean Tremolo Guitar]

[Final Chorus - Gospel Choir And Horns]
So leave the porch light burning low
```

- Write every chorus out; the model repeats nothing by itself **[official]**.
- One phrase per line, similar lengths within a section; long lines are rushed **[official]**.
- `(backing vocals)` in parentheses; stage directions only in tags **[official]**.
- A tag alone between sung sections is an instrumental passage (this works, because the song has words) **[official]**.
- Three minutes is about two verses, a pre-chorus, two or three choruses and a bridge **[official]**.

## Why a song sounds thin, and what to do

| What you hear | Change first |
|---|---|
| Thin, few layers | Name four to six instruments and give each a job; say "full band", "stacked harmonies" where it should be full |
| The same all the way through | Say what enters, drops out and returns; ask for a breakdown or a quiet bridge |
| The chorus doesn't lift | Make the verse and pre-chorus smaller, not the chorus bigger; save one layer for the last chorus |
| Pieces of a set sound alike | Change key, tempo, lead instrument and form, not only the mood words |
| Voices in an instrumental | Lyrics empty, "Instrumental" first; remove "choir", "vocal chops", "vocoder", and name the lead instrument |
| Words rushed or missing | More seconds or fewer lines |
| Long empty stretches | More lyrics or fewer seconds |
| Wrong key or tempo | Set them in the project (or `key`/`bpm` in the JSON), not only in words |
| Stops without an ending | A few seconds more; `tools/songs.py` fades such takes out; or Rewrite From Playhead near the end |
| Good start, bad later part | **Rewrite From Playhead** keeps the good part |
| One bad line or passage | **Edit Part of Song**: draw a region over it, change only that line in the lyrics |
| Right tune, wrong sound | **Cover in Another Style** keeps melody and chords |

The left column is common experience and the community guides below; the right column is **[advice]** except the
app features.

## Settings

- **Tempo, key, metre, length**: always as values; words are only hints **[official]**. The app sends the project's.
  From 0.4.1 on they also stand in the header of the score **[official: changelog]**; 0.3.3 could still write its score in
  another key, because the values reached only the plan. `tools/songs.py` also puts key and tempo first in the caption, which
  helped with 0.3.3: two pieces whose first four takes all missed the key kept it in 3 of 4 and 4 of 4 takes, and all 20 songs of
  the example library came out in the asked key **[measured, small sample]**.
- **Metre**: 3/4 works. 7/8 did not: four takes came out in 4/4 or 6/8 **[measured]**.
- **Takes**: each seed is another song. In the developer's benchmark the best of 8 takes scored 6.74 against 6.52 for the
  normal run on the musical mean **[official]**. Make 3-4 before rewriting a prompt that is nearly right.
- **Score first**: clearer words, a little less musical in the developer's benchmark (phoneme errors 0.081 against 0.095,
  musicality 5.66 against 5.74) **[official]**. Keep it on: it also gives the MIDI and makes covers possible.

## What we measured

2026-12-25, ACE Music 0.3.3, one French house prompt, F# minor, 122 BPM. Small tests: they show large effects only, and
nobody has judged the takes by ear.

**Do section tags help an instrumental?** The same caption with empty lyrics and with four tags, one of them deliberately
absurd (`[Intro - Solo Harp, No Drums]`), 45 s, seeds 500 and 501. The scores were identical, file for file. The audio
correlated 0.996 with the version without tags; repeating a seed gave exactly 1.0. So the tags change the rendering a
little and the composition not at all.

**Does a detailed caption give a better form?** 90 s, seeds 100-102. "Breakdown" is a drop of at least 15 dB below
110 Hz somewhere after the first 15 s and before the last 10 s; only the detailed caption asked for one.

| Caption | Takes with a clear breakdown | Loudness contrast (dB) | Right key in the score |
|---|---|---|---|
| "Instrumental French house." | 1 of 3 | 8.8, 8.2, 8.1 | 3 of 3 |
| A list of 13 tags | 1 of 3 | 7.5, 7.8, 8.8 | 3 of 3 |
| Roles and the whole arc (532 characters) | 1 of 3 | 9.4, 2.5, 9.1 | 3 of 3 |
| The same, *Score first* off | 1 of 3 | 3.8, 12.7, 4.4 | no score |

A caption can ask for a form but doesn't guarantee it, at least in 90 s. The seed mattered more than the wording: make
takes and choose. These numbers say nothing about which take sounds fuller or closer to the described instruments.

## Making a batch

```bash
uv run python -m composer.server.app                          # in another terminal, if it isn't running
uv run python tools/songs.py list
uv run python tools/songs.py show brass-funk > my-songs.json  # a starting point: edit it
uv run python tools/songs.py lint my-songs.json
uv run python tools/songs.py make --file my-songs.json --takes 3 --folder My_Album --stop
```

One entry (`lyrics` is a list of lines, empty for an instrumental; `timeSignature` and `genre` may be left out):

```json
{"id": "night-bus", "title": "Night Bus", "genre": "Trip hop", "bpm": 84, "key": "C minor", "timeSignature": "4/4",
 "duration": 180, "caption": "Instrumental trip hop. ...", "lyrics": []}
```

MP3s (320 kbit/s) and `songs.json` (prompt, seed, measurements, source WAV of every take) go to
`generations/ACE-Music/MP3/<folder>/`. The numbers find broken takes; they don't tell which one is good. Listen.

## Sources

Read 2026-12-25. "Older model" is ACE-Step 1.5: its advice on writing carries over, its settings don't.
No text was copied from sources without a licence; the example prompts and lyrics are our own.

| Source | Publisher | Kind | Date or version | Licence | Used for |
|---|---|---|---|---|---|
| [Prompting ACE Music V1 Flash](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/main/docs/PROMPTING.md) | ACE Music | official | 2026-12-25 | Apache-2.0 | Captions, section tags, limits, settings that override the text |
| [acemusic/lm/contract.py](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/main/acemusic/lm/contract.py) | ACE Music | official | v0.3.3 and v0.4.1 | Apache-2.0 | What the model really reads: tag-only lyrics become [Instrumental], the cut at 4,096 characters |
| [200 example prompts (SongBench)](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/main/acemusic/data/examples.json) | ACE Music | official | read 2026-12-25 | Apache-2.0 | Typical caption length and how sections are tagged |
| [How ACE Music V1 Flash works](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/main/docs/HOW_IT_WORKS.md) | ACE Music | official | read 2026-12-25 | Apache-2.0 | Plan, score, tokens, audio: why everything follows the plan |
| [Results](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/main/docs/RESULTS.md) | ACE Music | official | read 2026-12-25 | Apache-2.0 | The developer's own benchmarks: with a score, and best of 8 takes |
| [Changelog](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/main/docs/CHANGELOG.md) | ACE Music | official | 0.4.1 | Apache-2.0 | 0.4.1 keeps the requested key, tempo and metre in the score too |
| [Make a cover](https://github.com/ACE-Music/ACE-Music-V1-Flash/blob/main/docs/COVER.md) | ACE Music | official | read 2026-12-25 | Apache-2.0 | Covers follow a score; describe only the new style |
| [ACE-Music-V1-Flash model card](https://huggingface.co/ACE-Music/ACE-Music-V1-Flash) | ACE Music | official | read 2026-12-25 | Community License | Licence of the weights, languages |
| [ACE Music V1 Flash in ComfyUI](https://docs.comfy.org/tutorials/audio/ace-music/ace-music-v1-flash) | Comfy Org | vendor | read 2026-12-25 | not stated | Name the sung language when it is not English |
| [Text to Music template](https://comfy.org/hub/workflows/ace-music-v1-flash-text-to-music/) | Comfy Org | vendor | read 2026-12-25 | not stated | A long worked example caption with an arc |
| [ace-music-v1-flash-prompt (agent skill)](https://github.com/bno84/ace-music-v1-flash-prompt) | bno84 | community | 2026-12-14 | Apache-2.0 | Instrumentals: arrangement in the caption, lyrics empty |
| [ace-music-flash-prompter (agent skill, Japanese)](https://github.com/ukr8b3g-cmyk/ace-music-flash-prompter) | ukr8b3g-cmyk | community | 2026-12-14 | none: linked, not copied | Symptoms and what to change first; thin out before a chorus |
| [ACE Music v1 Flash prompt cookbook](https://github.com/hokchoi/ace-music-v1-flash-prompt-cookbook) | hokchoi | community | 2026-12-17 | MIT | Weak and strong wordings; its section script for instrumentals does not work on Flash |
| [ACE Music v1 Flash: 2B Music Model in ComfyUI](https://comfyui-wiki.com/en/models/ace-music/ace-music-v1-flash) | ComfyUI Wiki | community | 2026-12-11 | not stated | No negative prompt |
| [ACE Music open-sources v1 Flash](https://xiaohu.ai/en/article/ace-music-v1-flash/) | XiaoHu.AI | article | 2026-12-12 | not stated | Order of importance in a caption (repeats the official guide) |
| [ACE Music V1 Flash arrives](https://pasqualepillitteri.it/en/news/42025/ace-music-v1-flash-ai-songs-on-your-pc) | Pasquale Pillitteri | article | 2026-12-12 | not stated | How much lyric fits a 3-minute song |
| [How to Make Songs With Vocals Using ACE Music v1 Flash](https://grainzilla.com/how-to-make-songs-with-vocals-using-ace-music-v1-flash-in-comfyui-files-prompts-settings-and-an-edit-handoff/) | Grainzilla | article | December 2026 | not stated | Second-hand summary; its author has not run the model |
| [acestep-songwriting (agent skill)](https://github.com/ace-step/ACE-Step-1.5/blob/main/.claude/skills/acestep-songwriting/SKILL.md) | ACE-Step | older model | read 2026-12-25 | MIT | Lyric craft: even line lengths, one image instead of stacked adjectives |
| [ACE-Step 1.5 Tutorial](https://github.com/ace-step/ACE-Step-1.5/blob/main/docs/en/Tutorial.md) | ACE-Step | older model | read 2026-12-25 | MIT | Caption and tags must tell the same story |
| [ACE-Step 1.5 Prompt Complete Guide](https://note.com/rikunarita/n/n5c9d53950b27?hl=en) | Rikunarita (note.com) | older model | 2026-03-08 | not stated | Words per second (untested on Flash) |

**Where they disagree**

- *Tag lists for instrumentals*: the official guide and the hokchoi cookbook recommend them, the bno84 and ukr8b3g skills say
  they are dropped. The code and our test agree with the latter.
- *Tempo and key in the caption*: ACE-Step's docs say keep them out, Comfy's template puts them in. With Flash they do no harm,
  and the value fields decide.
- *Words per second and syllable counts* come from ACE-Step guides and are untested on Flash.
