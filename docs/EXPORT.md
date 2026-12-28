# Exporting

Press **Export**.

**Finished song** saves one 24-bit, 48 kHz WAV with everything you hear, recorded
voices included, levelled to about -14 LUFS with peaks under -1 dB.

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

Recordings live in the app, so only the app can export them. Choosing where to save
needs a person, so agents cannot export on their own.
