import type { LibraryPatch } from "./patches.ts";

/**
 * The sounds to reach for first. `studio-*` are layered, stereo and finished:
 * built once in memory by engine/studio-sounds.ts, so they cost a song almost
 * nothing to play. `real-*` are recordings of real instruments. Each is ready to
 * use at its suggested volume without any more effects.
 */

type Effects = LibraryPatch["effects"];
interface Extra { effects?: Effects; grid?: LibraryPatch["grid"]; note?: string }

/** A little of the same room on everything that needs one, so parts sound like they share a space. */
const room = (wet: number, decay = 1.6): NonNullable<Effects> => [{ type: "reverb", decay, preDelay: 0.018, wet }];
const hall = (wet: number, decay = 3.2): NonNullable<Effects> => [{ type: "reverb", decay, preDelay: 0.028, wet }];
const echo = (wet: number, delayTime = "8n."): NonNullable<Effects> => [{ type: "pingpong", delayTime, feedback: 0.32, wet }];

const sound = (prefix: "studio" | "real") => (
  name: string, role: LibraryPatch["role"], volume: number, octaves: [number, number], reference: string, tags: string, extra: Extra = {}, source = name,
): LibraryPatch => ({
  id: `${prefix}-${name}`,
  role,
  tags: [prefix, ...tags.split(" ")],
  reference,
  type: "Recording",
  options: { sound: prefix === "studio" ? `studio-${name}` : source },
  effects: extra.effects ?? [],
  mix: { volume, octaveLow: octaves[0], octaveHigh: octaves[1], ...(extra.note ? { note: extra.note } : {}) },
  grid: extra.grid ?? "16n",
});
const studio = sound("studio"), real = sound("real");

export const STUDIO_PATCHES: LibraryPatch[] = [
  // Drums
  studio("kick-punch", "kick", -2, [2, 2], "Round, clean house kick with a clear front: the first kick to try", "house pop edm dance punchy"),
  studio("kick-deep", "kick", -2, [2, 2], "Round, deep kick with a soft top", "deep-house lofi rnb ambient warm soft"),
  studio("kick-hard", "kick", -3, [2, 2], "Driven kick with a gritty body", "techno hard industrial dnb driving"),
  studio("kick-tight", "kick", -2, [2, 2], "Short kick that leaves the low end to the bass", "hip-hop garage dnb funk short"),
  studio("808", "sub", -4, [0, 2], "Long tuned 808 with warm harmonics, heard on small speakers", "trap hip-hop drill rnb sub bass 808 long", { note: "Give it notes (F0 to C2): it is the bassline. One note at a time; a step's slide glides into it" }),
  studio("808-hard", "sub", -4, [0, 2], "Clipped 808 with a hard front and a growl on top, loud on any speaker", "trap rage hip-hop rap drill distorted 808 clipped", { note: "Give it notes (F0 to C2): it is the bassline. One note at a time; a step's slide glides into it" }),
  studio("kick-trap", "kick", -2, [2, 2], "Short, clipped kick that punches through an 808", "trap rage hip-hop rap drill punchy short"),
  studio("snare-crack", "snare", -9, [2, 2], "Snare and clap as one tight backbeat", "pop edm house dnb bright"),
  studio("snare-fat", "snare", -6, [2, 2], "Low, wide snare with weight", "hip-hop rock halftime fat"),
  studio("snare-trap", "snare", -5, [2, 2], "Hard rap snare: knock, crack and clap in one hit", "trap drill hip-hop rap rage sharp"),
  studio("clap-dry", "clap", -6, [2, 2], "Tight, dry rap clap with no tail", "trap rage hip-hop rap drill dry tight"),
  studio("hat-trap", "hat", -8, [2, 2], "Bright drum machine hat that stays even in fast rolls", "trap rage hip-hop rap drill rolls tight", { note: "Ratchet 2 is a 32nd roll, 3 a triplet; ramp velocity up into the snare" }),
  studio("clap", "clap", -6, [2, 2], "Wide layered clap", "house pop techno wide"),
  studio("snap", "clap", -7, [2, 2], "Finger snap with a small room", "rnb pop lofi soft"),
  studio("hat", "hat", -7, [2, 2], "Clean, crisp closed hat", "house pop techno crisp", { note: "Vary velocity: softer hits are darker" }),
  studio("open-hat", "hat", -10, [2, 2], "Smooth open hat", "house techno disco offbeat"),
  studio("ride", "hat", -11, [2, 2], "Smooth ride with a clear ping", "techno house jazz dnb"),
  studio("crash", "fx", -10, [2, 2], "Wide crash for the start of a section", "impact transition cymbal"),
  studio("shaker", "perc", -10, [2, 2], "Soft, wide shaker", "house latin afro groove"),
  studio("hand-drum", "perc", -9, [2, 4], "Tuned hand drum", "afro latin organic world", { note: "Takes notes, so tune it to the key" }),
  studio("impact", "fx", -6, [2, 2], "Deep hit with a long tail, for drops and section starts", "cinematic impact drop transition"),
  // Bass
  studio("bass-sub", "sub", -6, [1, 2], "Clean sub with just enough harmonics to hear", "sub deep clean house dnb rnb", { note: "One note at a time" }),
  studio("bass-round", "bass", -6, [1, 2], "Warm analog-style bass", "warm analog pop funk house synthwave"),
  studio("bass-pluck", "bass", -6, [1, 2], "Short, bouncy plucked bass", "house garage pop plucky bounce"),
  studio("bass-reese", "bass", -6, [1, 2], "Two detuned saws around a clean sub: warm, wide and steady", "dnb dubstep dark reese moving", { grid: "8n" }),
  studio("bass-growl", "bass", -9, [1, 2], "Aggressive talking bass", "dubstep edm aggressive growl"),
  // Keys, chords and pads
  studio("keys-tines", "keys", -6, [3, 5], "Soft electric piano, wide and warm", "rnb soul lofi neo-soul house electric-piano rhodes", { effects: room(0.24, 2), grid: "8n" }),
  studio("keys-velvet", "chords", -8, [3, 5], "Soft, wide saw chords that open and close", "house garage pop warm chords analog deep-house", { effects: room(0.24, 2), grid: "8n" }),
  studio("keys-organ", "keys", -8, [3, 5], "Drawbar organ through a turning speaker", "house gospel soul organ", { effects: room(0.12), grid: "8n" }),
  studio("chord-stab", "chords", -7, [3, 4], "Analog chord stab with bite", "house techno garage stab", { effects: [...room(0.14), ...echo(0.12)] }),
  studio("supersaw", "chords", -4, [3, 5], "Huge detuned saw stack, wide and bright", "trance edm future-bass pop anthem", { effects: hall(0.18, 2.4), grid: "8n" }),
  studio("brass", "chords", -7, [3, 4], "Warm eighties synth brass", "synthwave pop retro brass", { effects: room(0.16), grid: "8n" }),
  studio("pad-warm", "pad", -10, [3, 5], "Slow, wide analog pad", "ambient house pop warm lush", { effects: hall(0.24), grid: "4n" }),
  studio("pad-choir", "pad", -8, [3, 5], "Choir that breathes, moving between oo and oh", "ambient cinematic vocal choir trap", { effects: hall(0.28), grid: "4n" }),
  studio("pad-dusk", "pad", -8, [3, 4], "Dark analog pad that slowly opens and closes", "trap rap drill rnb dark moody cinematic lofi", { effects: hall(0.22, 2.6), grid: "4n" }),
  studio("pad-glass", "pad", -9, [3, 5], "Clear, shimmering glass pad", "ambient cinematic airy bright", { effects: hall(0.28), grid: "4n" }),
  // Leads, plucks and bells
  studio("lead-ember", "lead", -10, [4, 5], "Warm twin-saw lead with a soft pluck at the front", "synthwave pop trance hook warm", { effects: [...echo(0.17), ...room(0.18, 2)], note: "One note at a time; a step's slide glides into it" }),
  studio("lead-reed", "lead", -9, [4, 5], "Hollow, expressive reed lead", "house rnb melodic soft hook", { effects: [...echo(0.14), ...room(0.12)], note: "One note at a time; a step's slide glides into it" }),
  studio("pluck-prism", "pluck", -9, [4, 6], "Bright glassy pluck", "melodic house trance pop arp", { effects: [...echo(0.18), ...hall(0.14, 2)] }),
  studio("pluck-saw", "pluck", -7, [3, 5], "Snappy saw pluck", "trance house progressive arp", { effects: [...echo(0.16), ...hall(0.14, 2)] }),
  studio("lead-rage", "lead", -9, [3, 5], "Wide, distorted synth lead", "rage trap rap hyperpop distorted aggressive synth", { effects: room(0.1) }),
  studio("bell-dark", "bell", -8, [3, 5], "Dark, slightly out-of-tune bell pluck", "trap drill rap dark eerie melodic bell", { effects: [...echo(0.12), ...room(0.2, 2)] }),
  studio("bell-glass", "bell", -7, [4, 6], "Clear bell with a long, clean tail", "ambient trap rnb melodic bell", { effects: hall(0.2, 2.6) }),
  // Real instruments
  real("grand", "keys", -6, [2, 6], "Real concert grand piano in stereo", "recorded acoustic piano grand pop ballad emotional cinematic", { effects: room(0.12, 2), note: "Chords and melodies; velocity changes the tone" }),
  real("nylon-guitar", "pluck", -5, [2, 5], "Real nylon-string guitar", "recorded acoustic guitar latin bossa folk lofi", { effects: room(0.16) }),
  real("electric-guitar", "pluck", -4, [2, 5], "Real clean electric guitar, doubled left and right", "recorded guitar clean indie rnb lofi funk", { effects: room(0.14) }),
  real("electric-bass", "bass", -6, [1, 3], "Real electric bass, fingered", "recorded bass funk soul rock pop indie", { note: "One note at a time; velocity changes the tone" }),
  real("upright-bass", "bass", -5, [1, 3], "Real plucked double bass", "recorded acoustic bass jazz lofi swing", { note: "One note at a time" }),
  real("vibraphone", "bell", -4, [3, 6], "Real vibraphone", "recorded mallet jazz lofi dreamy soul", { effects: room(0.18, 2.2) }),
  real("strings", "pad", -9, [2, 6], "Real string section in stereo", "recorded orchestral cinematic strings emotional", { effects: hall(0.2, 2.6), grid: "4n" }),
  real("brass-section", "chords", -9, [2, 5], "Real brass section in stereo", "recorded orchestral brass horns cinematic funk", { effects: room(0.18, 2), grid: "8n" }),
  real("flute", "lead", -3, [4, 6], "Real flute", "recorded woodwind jazz cinematic folk soft", { effects: room(0.2, 2.2), grid: "8n" }),
  real("saxophone", "lead", -2, [3, 5], "Real tenor saxophone", "recorded woodwind jazz soul rnb sax", { effects: room(0.18, 2), grid: "8n" }),
];
