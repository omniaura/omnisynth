# Exporting

Press **Export**.

**Finished song** masters the song and plays it to you before anything is saved.
You need to set nothing. See [mastering](#mastering).

**For another music app** makes a folder with:

- one 24-bit WAV per part and per recorded track
- a MIDI file with a track per part, tempo and meter changes, and section names
- the full mix, for reference

Every WAV starts at bar 1 and has the same length, so drag them all in at the start
of the project. Part stems leave out the song's overall compression and limiting, so
adding them together does not exactly match the full mix.

Recorded voices are added after the song's overall effects, so an echo or reverb placed on
the whole song is heard on the music but not on the voice.

Parts that are muted, or silenced because another is soloed, are left out of the audio.
The MIDI file has every part. A song without sections is repeated to at least 16
bars. Songs with sections land once more on the first beat, as they do when they loop, and ring out for three seconds.

MIDI carries notes, not sounds. Chance steps are written when they are more likely than
not to play. Changes made by evolution rules during playback are not written.

Songs written in Strudel export from **Ditto Files → Export an audio mix**, or with
`omnisynth render --stems`.

From the command line:

```sh
omnisynth midi song.omnisynth --out song.mid
omnisynth render song.omnisynth --out beat.wav
```

Recordings live in the app. To use one on the command line, export the song for another
music app first and pass the recording's WAV with `--voice`. Choosing where to save needs
a person, so agents cannot save an export from the app on their own.

## Mastering

The standard master is one 24-bit, 48 kHz WAV with everything you hear, recorded voices
included. It aims for -14 LUFS, a common loudness for streaming, with peaks under -1 dB. Voices that sit too
far under the music to follow are brought up a little. If the song cannot get that loud
without flattening its hits, it stops short and says so.

Compare **Mastered** with **Before**, then say what you would change:

- "I want the vocals to dominate the track"
- "quiet the vocals and the drums need to snap really bright"
- "warmer, and a bit louder"

Each request builds on the last one. **Start over** goes back to the standard master.
Requests can move the vocals, the drums, the bass, the rest of the music or a part you
name (level, brightness and punch), and the whole song (loudness, lows, highs, width and
how much of the quiet and loud contrast to keep). They are saved with the song and can be
undone. They change the exported file only, never the song's own mix.

With an AI connected, it reads your words. Without one, or when it is an agent installed on
your computer, OmniSynth reads them itself and tells you what it did not understand. The
sound is always made on your computer.

Producer and other agents use `master_song` and `mastering_status`. What they master
appears on the same screen, ready to hear and save.

The command line makes the same master:

```sh
omnisynth master song.omnisynth --voice "Lead vocal.wav" --out song.wav
omnisynth master song.omnisynth --prompt "vocals should dominate" --before before.wav --out song.wav
omnisynth master song.omnisynth --prompt "drums need to snap" --plan
```

Songs written in Strudel have no separate parts to change. Render them first and master the
WAV, where requests about the whole song work.
