# Recording

**Simple view:** press **Sing or rap over it**. **Studio:** press the red
record button in the top bar, or **R**. You hear one bar of clicks, then the song
plays from the playhead while you record. Press it again when you are done, and the
playhead goes back to where the take began. Undo removes the take.

- **Microphone** lists every input your computer sees, including wireless receivers and
  audio interfaces. macOS asks for permission the first time. On Windows, allow
  desktop apps under **Settings → Privacy & security → Microphone**.
- Wear headphones, or the microphone picks up the beat.
- Recording again over the same bars replaces that stretch and keeps the rest.
- A take longer than the song keeps the beat looping underneath.
- If the microphone disconnects, everything up to that point is kept.
- Each voice track has mute, solo, volume and a name. In Studio you can add more
  tracks, turn on the metronome in the top bar, or hear yourself through the speakers.
- Click the ruler above the tracks to start from that bar. A loop is ignored during a take.

The metronome and count-in are never part of the song. The microphone is only on
during a take, or while **Hear myself** is on.

## Timing

Takes are captured on the same audio clock that plays the music. OmniSynth then
removes the delay your speakers and microphone report. Bluetooth headphones often
report less delay than they have, so wired headphones give the tightest result.

## Where recordings live

Audio stays in OmniSynth's storage on the computer that recorded it. **Export** puts it
in a finished song or in stems. Project files, share links and Ditto Files do **not**
include it. A project opened
elsewhere shows where the take was. Deleting a track or using Undo does not erase
its audio from that computer.

## If OmniSynth closes while you record

In the desktop app, a recording is stored every second while you make it. If you
quit in the middle, everything you sang is in the song the next time it opens. After
a crash, at most about the last second is missing. The take goes where it would
have gone, and Undo removes it. If you open another song during a recording, the take
waits for its own song.

## Agents

The producer can use `add_audio_track`, `update_audio_track`,
`remove_audio_track`, `record_audio`, `list_microphones` and `set_metronome`.
Recordings are not sent to the AI. When the producer wants to record, OmniSynth
asks you first. When another app asks to record, OmniSynth asks you first. Jobs
started from links cannot record.
