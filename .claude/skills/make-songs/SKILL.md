---
name: make-songs
description: Make finished songs, instrumentals, game music or an album as MP3 files with ACE Music V1 Flash through the Musica1 Composer. Use when the user asks for music, songs, tracks or background music ("tee biisejä", "tee musiikkia peliin", "make a song like ..."), or for more versions of ones made before. For testing which prompt works best, use explore-song-prompts.
---

# Make songs with ACE Music V1 Flash

Read `docs/ace-music-prompting.md` first: it says how the model reads a prompt. The tool is
`tools/songs.py` (its docstring has the commands); prompts are JSON in the format of
`composer/src/data/song-prompts.json`.

1. **Settle the order.** How many pieces, sung or instrumental, language, length, where they are used.
   Ask only what changes the result; otherwise choose and say what you chose.
2. **Turn references into sound.** When the user names an artist or a track, look up what it is, then
   describe tempo, instruments, roles, form and mix. Never put artist or track names in a prompt, and
   never copy lyrics or a melody: write new ones.
3. **Write the prompts** into a JSON file in your scratch folder. Start from the closest library entry
   (`songs.py list funk`, `songs.py show brass-funk`). Make the pieces differ in key, tempo, lead
   instrument and form, or they will sound like one song.
   - Instrumental: `lyrics` empty, the arc told in the caption.
   - Song: one short arrangement note per section tag, every chorus written out.
4. **Check**: `uv run python tools/songs.py lint my-songs.json`. Fix errors, consider warnings.
5. **Start the backend** in the background if `http://127.0.0.1:8000/api/health` does not answer:
   `uv run python -m composer.server.app`. Look at GPU memory first (`nvidia-smi`): the models need about
   9 GB in low-VRAM mode. Don't stop other programs to make room; tell the user what holds the memory.
6. **Make them** in the background, at least two takes each:
   `uv run python tools/songs.py make --file my-songs.json --takes 2 --folder My_Album --stop`
   On an RTX 4090 expect about half the length of the music, plus 1-4 minutes of loading.
7. **Read the output.** `silent` seconds, a very short take or `FAILED` mean a broken take: make another
   with a new seed. The numbers find broken takes. They do not say which one sounds good.
8. **Hand over**: the full folder path, one line per piece, which takes to compare, and plainly that
   you have not listened to them. Leave the originals (`generations/ACE-Music/Songs`) in place.
   Stop the backend if you started it.

A take that starts well and goes wrong later: **Rewrite From Playhead** in the Composer. The same tune
in another style: **Cover in Another Style**. Both beat rewriting the prompt.

Songs may be used commercially within ACE Music's community licence (README, "ACE Music V1 Flash");
an app that offers them must show "ACE Music" with its link.
