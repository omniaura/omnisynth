import { INSTRUMENT_PRESETS } from "../engine/presets.ts";
import { PATCH_LIBRARY, type LibraryPatch } from "./patches.ts";

/**
 * Sounds Producer no longer reaches for, each with the one to use instead. They
 * are never removed or changed: saved songs that use them must keep sounding the
 * same, and anyone can still pick one by name.
 */
export const RETIRED: Readonly<Record<string, string>> = {
  // The first built-in synths
  synth: "studio-lead-reed",
  "fat-synth": "studio-supersaw",
  "square-synth": "studio-lead-reed",
  "sine-pad": "studio-pad-glass",
  "fm-bass": "studio-bass-round",
  "fm-bell": "studio-bell-glass",
  "fm-pluck": "studio-pluck-prism",
  "am-synth": "studio-lead-reed",
  kick: "studio-kick-punch",
  tom: "studio-hand-drum",
  hihat: "studio-hat",
  cymbal: "studio-crash",
  snare: "studio-snare-crack",
  clap: "studio-clap",
  rim: "real-rim",
  "noise-sweep": "fx-riser-noise",
  pluck: "real-nylon-guitar",
  guitar: "real-electric-guitar",
  "lofi-piano": "real-piano",
  "lofi-keys": "studio-keys-tines",
  "electric-piano": "studio-keys-tines",
  "vintage-keys": "studio-keys-tines",
  organ: "studio-keys-organ",
  "soft-pad": "studio-pad-warm",
  "sub-bass": "studio-bass-sub",
  "synth-bass": "studio-bass-round",
  brass: "studio-brass",
  "choir-pad": "studio-pad-choir",
  "acid-bass": "bass-303",
  "wobble-bass": "studio-bass-growl",
  "reese-bass": "studio-bass-reese",
  "detuned-saw": "studio-supersaw",
  "dark-pad": "studio-pad-warm",
  "string-pad": "real-strings",
  "glass-bell": "studio-bell-glass",
  "tape-keys": "studio-keys-tines",
  "metallic-perc": "studio-hand-drum",
  "glitch-perc": "studio-snap",
  // Library patches
  "kick-909": "studio-kick-punch",
  "kick-808": "studio-808",
  "kick-dnb": "studio-kick-tight",
  "snare-909": "studio-snare-crack",
  "snare-dnb": "studio-snare-crack",
  "clap-909": "studio-clap",
  "hat-closed-909": "studio-hat",
  "hat-open-909": "studio-open-hat",
  "hat-trap": "studio-hat-trap",
  "ride-909": "studio-ride",
  "rim-808": "real-rim",
  "perc-glitch": "studio-snap",
  "sub-sine": "studio-bass-sub",
  "bass-moog": "studio-bass-round",
  "bass-juno-house": "studio-bass-pluck",
  "bass-reese": "studio-bass-reese",
  "bass-prism": "studio-bass-pluck",
  "bass-wobble": "studio-bass-growl",
  "bass-growl-fm": "studio-bass-growl",
  "bass-fm-dx": "studio-bass-pluck",
  "bass-pluck-garage": "studio-bass-pluck",
  "keys-m1-piano": "real-grand",
  "keys-m1-organ": "studio-keys-organ",
  "keys-rhodes": "studio-keys-tines",
  "chords-juno-stab": "studio-chord-stab",
  "chords-trance-supersaw": "studio-supersaw",
  "chords-dark-stab": "studio-chord-stab",
  "pad-juno-strings": "studio-pad-warm",
  "pad-dark-drone": "studio-pad-warm",
  "pad-airy": "studio-pad-glass",
  "pad-choir-glass": "studio-pad-choir",
  "lead-supersaw": "studio-supersaw",
  "lead-pwm-synthwave": "studio-lead-ember",
  "pluck-trance": "studio-pluck-saw",
  "pluck-garage-organ": "studio-pluck-prism",
  "pluck-karplus": "real-nylon-guitar",
  "bell-fm-silver": "studio-bell-glass",
  "bell-dx-ep": "studio-keys-tines",
  "fx-impact-sub": "studio-impact",
  // A recording with a harsh edge that stood out in every mix it was in
  "real-crash": "studio-crash",
};

export const isRetired = (id: string): boolean => Object.hasOwn(RETIRED, id);

/** The library patches worth reaching for, studio sounds first. */
export const PALETTE: LibraryPatch[] = PATCH_LIBRARY.filter((patch) => !isRetired(patch.id));

/** Everything a new part can use: the palette, then sounds made for this song. */
export function offeredInstruments(): string[] {
  const own = Object.keys(INSTRUMENT_PRESETS).filter((id) => INSTRUMENT_PRESETS[id].custom);
  return [...new Set([...PALETTE.map((patch) => patch.id), ...own])];
}

/** The instrument menu: good sounds by what they do, this song's own, and the older ones last. */
export function instrumentGroups(): { label: string; ids: string[] }[] {
  const groups: [string, LibraryPatch["role"][]][] = [
    ["Drums", ["kick", "snare", "clap", "hat", "perc"]],
    ["Bass", ["sub", "bass"]],
    ["Keys and chords", ["keys", "chords"]],
    ["Pads", ["pad"]],
    ["Leads, plucks and bells", ["lead", "pluck", "bell"]],
    ["Effects", ["fx"]],
  ];
  const offered = new Set(PALETTE.map((patch) => patch.id));
  const rest = Object.keys(INSTRUMENT_PRESETS).filter((id) => !offered.has(id));
  return [
    { label: "This song's sounds", ids: rest.filter((id) => INSTRUMENT_PRESETS[id].custom) },
    ...groups.map(([label, roles]) => ({ label, ids: PALETTE.filter((patch) => roles.includes(patch.role)).map((patch) => patch.id) })),
    { label: "Older sounds", ids: rest.filter((id) => !INSTRUMENT_PRESETS[id].custom) },
  ].filter((group) => group.ids.length);
}
