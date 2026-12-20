import { design, readSounds, instruments, patches, type Sounds } from "./voices.ts";

// Offline sketches. The draft is the source of truth, including after undo or import.
export const styles = ["house", "broken", "gallop", "afterglow"] as const;
export const parts = ["kick", "snap", "hats", "bass", "keys", "hook"] as const;
export const sections = ["song", "intro", "groove", "break", "drop", "outro"] as const;
export type Sketch = Sounds & {
  style: typeof styles[number]; section: typeof sections[number]; bpm: number;
  clips?: number[]; drums?: string[];
  brightness: number; variation: number; levels: number[]; mute: string[]; solo: string[];
};

export function sketch(input: Partial<Sketch> = {}): Sketch {
  const { style = "house", section = "song", bpm = style === "house" ? 124 : style === "broken" ? 86 : style === "afterglow" ? 122 : 148,
    brightness = 55, variation = 0, levels = parts.map(() => 100), mute = [], solo = [] } = input;
  const range = (x: number, min: number, max: number) => Number.isFinite(x) && x >= min && x <= max;
  if (!styles.includes(style) || !sections.includes(section)) throw Error("Choose house, broken, gallop or afterglow and a valid section.");
  if (!range(bpm, 40, 300) || !range(brightness, 0, 100) || !Number.isInteger(variation) || !range(variation, 0, 3))
    throw Error("Use BPM 40–300, brightness 0–100 and variation 0–3.");
  if (!Array.isArray(levels) || levels.length !== parts.length || !levels.every(n => range(n, 0, 150)))
    throw Error("Give six levels from 0 to 150.");
  for (const group of [mute, solo]) {
    if (!Array.isArray(group) || group.length > parts.length || !group.every(p => parts.some(part => part === p)))
      throw Error("Choose from " + parts.join(", "));
  }
  const { clips, drums } = input;
  if (clips !== undefined && (!Array.isArray(clips) || clips.length !== 8 ||
    !clips.every(n => Number.isInteger(n) && range(n, 0, 63)))) throw Error("Give eight clip masks from 0 to 63.");
  if (drums !== undefined && (!Array.isArray(drums) || drums.length !== 3 ||
    !drums.every(row => typeof row === "string" && row.length === (style === "gallop" ? 14 : 16) && /^[x-]+$/.test(row))))
    throw Error("Give kick, snap and hats grids using x for a hit and - for a rest (14 steps for gallop, otherwise 16).");
  return { style, section, bpm, brightness, variation, levels, mute, solo,
    ...(clips && { clips }), ...(drums && { drums }), ...readSounds(input) };
}

export const blocks = ["Intro", "Groove", "Break", "Drop", "Groove", "Break", "Drop", "Outro"];
export const bars = [4,8,4,8,8,4,8,4];
export const defaultClips = [20,31,48,63,31,48,63,22];

export function gains(s: Sketch) {
  return parts.map((name, i) => s.mute.includes(name) || (s.solo.length && !s.solo.includes(name)) ? 0 : s.levels[i] / 100);
}

export function drumGrid(style: Sketch["style"]) {
  const odd = style === "gallop";
  const row = (hits: number[]) => Array.from({ length: odd ? 14 : 16 }, (_, i) => hits.includes(i) ? "x" : "-").join("");
  return [row(odd ? [0,4,8,11] : style === "broken" ? [0,3,6,10,14] : [0,4,8,12]),
    row(odd ? [4,10] : style === "broken" ? [8] : [4,12]), "x".repeat(odd ? 14 : 16)];
}

// A deliberately small offline vocabulary. Freeform production lives in Producer.
export function fromBrief(text: string): Sketch {
  const brief = text.toLowerCase().trim();
  if (!brief || brief.length > 240) throw Error("Describe a beat in 1–240 characters.");
  const style = /7\/8|gallop|\bodd\b/.test(brief) ? "gallop" : /broken|hip.?hop|lo.?fi|downtempo/.test(brief)
    ? "broken" : /classic|jackin|house/.test(brief) ? "house" : "afterglow";
  const tempo = brief.match(/\b(\d{1,4})\s*bpm/);
  const sounds: Sounds = {};
  for (const part of instruments) sounds[part] = patches[part].find(p => brief.split(/[^a-z]+/).includes(p));
  return sketch({ ...sounds, style, bpm: tempo ? Number(tempo[1]) : undefined,
    section: /song|arrange|full/.test(brief) ? "song" : /intro/.test(brief) ? "intro" : "drop",
    brightness: /dark|warm|soft/.test(brief) ? 24 : /bright|shiny/.test(brief) ? 87 : 55,
    variation: /dream|float/.test(brief) ? 2 : /drive|club/.test(brief) ? 1 : 0,
    mute: parts.filter(part => new RegExp("\\bno " + part + "\\b").test(brief)),
    levels: /heavy bass|big bass/.test(brief) ? [100,95,88,124,89,95] : undefined });

}

const prefix = "// OmniSynth Studio ";
export function studioCode(input: Partial<Sketch>): string {
  const config = sketch(input);
  const { style, section, bpm, variation, brightness, levels, mute, solo } = config;
  const odd = style === "gallop", slow = style === "broken";
  const grid = (hits: number[], sound: string) =>
    Array.from({ length: odd ? 14 : 16 }, (_, i) => hits.includes(i) ? sound : "~").join(" ");
  const kick = grid(odd ? [0,4,8,11] : slow ? [0,3,6,10,14] : [0,4,8,12], "sbd");
  const back = odd ? [4,10] : slow ? [8] : [4,12];
  const bass = odd ? "~ f1 f2 ~ ~ f1 ~ c2 ~ f1 ~ ~ eb2 ~" : slow ?
    "f1 ~ ~ ~ c2 ~ eb2 ~ ~ ~ f1 ~ ~ g1 ~ ~" : "~ ~ f1 ~ ~ c2 f2 ~ ~ ~ f1 ~ ~ eb2 ~ c2";
  const melody = ["c5 ab4 g4 eb5 c5", "ab4 c5 f5 g5 eb5", "g4 eb4 f4 c5 ab4", "c5 g5 f5 eb5 g4"][variation].split(" ");
  const hook = grid(odd ? [0,3,6,9,12] : [2,5,7,10,14], "X").replace(/X/g, () => melody.shift()!);
  const answer = grid(odd ? [2,5,8,11] : [1,6,9,13], "X");
  const phrase = (notes: string[]) => answer.replace(/X/g, () => notes.shift()!);
  const lead = `<[${hook}] [${phrase(["eb5","c5","bb4","g4"])}] [${hook}] [${phrase(["ab4","g4","eb4","f4"])}]>`;
  const pickup = grid(odd ? [0,4,7,8,12] : slow ? [0,3,6,11,13] : [0,4,8,12,15], "sbd");
  const cutoff = 650 + brightness * 46;
  let hookNotes = lead;
  const chordNotes = 'note("<[ab3,c4,eb4,g4] [g3,bb3,d4,f4] [f3,ab3,c4,eb4] [g3,bb3,c4,eb4]>")';
  const voices = [
    `s("<[${kick}] [${kick}] [${kick}] [${pickup}]>").gain(.48)`,
    `stack(s("${grid(back,"white")}").hpf(1250).decay(.11).sustain(0).gain(.42), note("${grid(back,"d3")}").s("sine").decay(.085).sustain(0).gain(.29)).room(.1)`,
    `s("white*${odd ? 14 : 16}").hpf(7800).decay(".019 .013 .063 .015").sustain(0).pan(".38 .6 .52 .45").gain(".08 .031 .155 .05")`,
    `stack(root.s("sine").gain(.25), root.add(note(12)).s("triangle").fm(1.7).fmh(2).lpf(${cutoff}).gain(.16), root.add(note(24)).s("sawtooth").hpf(260).lpf(1450).gain(.34)).attack(.005).decay(.16).sustain(.5).release(.06)`,
    `note("<[ab3,c4,eb4,g4] [g3,bb3,d4,f4] [f3,ab3,c4,eb4] [g3,bb3,c4,eb4]>").s("${slow ? "triangle" : "sawtooth"}").lpf(${cutoff * .44}).attack(.06).decay(.45).sustain(.22).release(.35).room(.38).gain(.095)`,
    `note("${lead}").s("${slow ? "triangle" : "sine"}").fm(${(odd ? 2 : .6) + brightness / 28}).fmh("${odd ? "3 5 2 3" : slow ? "1 2 1 2" : "2 3 2 1.5"}").fmdecay(.09).fmsustain(.08).decay(${slow ? .47 : odd ? .155 : .21}).sustain(0).release(.12).delay(.25).delaytime(${45/bpm}).delayfeedback(.33).room(.27).gain(.31)`,
  ];
  if (style === "afterglow") {
    const echo = 45 / bpm;
    const motif = ["c5 eb5 ab4 g4", "ab4 c5 f5 eb5", "g4 bb4 eb5 c5", "eb5 c5 ab4 f4"][variation].split(" ");
    const [a,b,c,d] = motif;
    const riff = `<[~ ~ ${a}@2 ~ ${b} ~ ${c}@2 ~ ~ ${d} ~ ~ ~ ~] [~ ${a}@2 ~ ~ ~ ${d} ~ ~ ${c}@3 ~ ~ ~ ~] [~ ~ ${a}@2 ~ ${b} ~ ${c}@2 ~ ~ ${d} ~ ~ ${b} ~] [${c}@3 ~ ~ ~ ${d} ~ ~ ~ f4@4 ~ ~]>`;
    hookNotes = riff;
    voices[0] = 'stack(s("sbd*4").gain(.58),note("f1*4").s("sine").penv(17).pdecay(.026).decay(.125).sustain(0).gain(.38),s("white*4").hpf(1800).lpf(5100).decay(.007).sustain(0).gain(.18))';
    voices[1] = 'stack(s("~ white ~ white").hpf(980).lpf(7200).decay(.13).sustain(0).gain(.42),s("~ [white white white]@0.25 ~@0.75 ~ [white white white]@0.25 ~@0.75").bandf(1600).bpq(1.1).decay(.036).sustain(0).gain(.29),note("~ d3 ~ d3").s("triangle").decay(.11).sustain(0).gain(.24)).room(.18)';
    voices[2] = 'stack(s("white*16").hpf(7900).decay(".012 .017 .095 .019").sustain(0).pan(".44 .32 .55 .67").gain(".065 .048 .21 .055"),note("~ ~ ~ [d6 ~ a6 ~]").s("square").fm(4.2).fmh(3.74).hpf(5500).decay(.046).sustain(0).pan(.7).gain(.057))';
    voices[3] = `stack(root.s("sine").gain(.42),root.add(note(12)).s("triangle").lpf(${cutoff}).gain(.24),root.add(note(24)).s("sawtooth").hpf(175).lpf(910).gain(.16)).attack(.004).decay(.14).sustain(.45).release(.056)`;
    voices[4] = `stack(chords.s("sawtooth").detune(-6).pan(.24),chords.s("sawtooth").detune(6).pan(.76)).hpf(175).lpf(${Math.round(cutoff*.59)}).attack(.034).decay(.32).sustain(.24).release(.32).room(.38).gain(.088)`;
    voices[5] = `stack(note("${riff}").s("triangle").fm("1.2 1.55 1 .68").fmh(2).fmdecay(.09).fmsustain(.03).gain(.33),note("${riff}").add(note(12)).s("sine").decay(.075).gain(.105)).attack(.004).decay(.34).sustain(.13).release(.26).delay(.33).delaytime(${echo}).delayfeedback(.36).room(.32)`;
  }
  if (config.drums) {
    const pattern = (i: number, hit: string) => [...config.drums![i]].map(ch => ch === "x" ? hit : "~").join(" ");
    const original = drumGrid(style);
    if (style === "afterglow") {
      // Sequence every layer together, including the transient and clap flam.
      if (config.drums[0] !== original[0]) voices[0] = voices[0].replace(/(sbd|f1|white)\*4/g, (_, hit) => pattern(0, hit));
      if (config.drums[1] !== original[1]) voices[1] = voices[1]
        .replace("~ white ~ white", pattern(1, "white"))
        .replace("~ d3 ~ d3", pattern(1, "d3"))
        .replace(/~ \[white white white\].*?0\.75"/, pattern(1, "[white white white]") + '"');
      if (config.drums[2] !== original[2]) voices[2] = voices[2]
        .replace("white*16", pattern(2, "white"))
        .replace("~ ~ ~ [d6 ~ a6 ~]", [...config.drums[2]].map((hit,i) => hit === "x" && i === 12 ? "d6" : hit === "x" && i === 14 ? "a6" : "~").join(" "));
    } else {
      if (config.drums[0] !== original[0]) voices[0] = `s("${pattern(0,"sbd")}").gain(.48)`;
      if (config.drums[1] !== original[1]) voices[1] = voices[1]
        .replace(grid(back, "white"), pattern(1, "white")).replace(grid(back, "d3"), pattern(1, "d3"));
      if (config.drums[2] !== original[2]) voices[2] = voices[2].replace(/white\*\d+/, pattern(2, "white"));
    }
    // Dense rolls use a short pitch envelope. A distortion curve for each
    // individual kick would exhaust the offline graph before bar 48.
    const hits = config.drums.map(row => row.split("x").length - 1);
    if (hits[0] > 8) {
      voices[0] = `stack(note("${pattern(0,"f1")}").s("sine").penv(29).pdecay(.023).decay(.08).sustain(0).release(.009).gain(.51),s("${pattern(0,"white")}").hpf(1900).decay(.008).sustain(0).gain(.09))`;
    }
    if (hits[1] > 4) voices[1] += `.mul(gain(${Math.sqrt(3 / hits[1])}))`;
  }
  design(voices, config, "chords", "motif", bpm, cutoff);
  const lines = voices.map((voice, i) => {
    const name = parts[i];
    const level = mute.includes(name) || (solo.length && !solo.includes(name)) ? 0 : levels[i] / 100;
    return `const lane${i} = ${voice}.mul(gain(${level})).orbit(${i}) // ${name}`;
  });
  const scenes = ["24", "01234", "45", "012345", "124"];
  const scene = (id: string, finalDrop: boolean = false) => {
    const lanes = [...id].map(i => "lane" + i);
    if (finalDrop && config.reply && id.includes("5")) {
      // Use the hook's orbit and gain, including mute/solo and live fader moves.
      lanes.push(`lane5.add(note(12)).late(${odd ? "3/14" : "3/16"}).mul(gain(${config.reply / 250}))`);
    }
    return "stack(" + lanes.join(",") + ")";
  };
  const play = section === "song" && config.clips ?
    "arrange(" + config.clips.map((mask, i) => {
      const lanes = parts.map((_, j) => mask & (1 << j) ? String(j) : "").join("");
      return `[${bars[i]}, ${lanes ? scene(lanes, i === 6) : "silence"}]`;
    }).join(",\n  ") + ")" : section === "song" ?
    "arrange(" + [0,1,2,3,1,2,3,4].map((i, block) => `[${[4,8,4,8,4][i]}, ${scene(scenes[i], block === 6)}]`).join(",\n  ") + ")" :
    scene(scenes[sections.indexOf(section)-1], section === "drop");
  return [prefix + JSON.stringify(config), odd ? "// @meter 7/8" : "// @meter 4/4", `setcpm(${bpm}/${odd ? 3.5 : 4})`, ...(style === "afterglow" ? [
    'const root = note("<[~ ~ f1 ~ ~ c2 f2 ~ ~ ~ f1 ~ ~ eb2 ~ c2] [~ ~ db2 ~ ~ ab1 db2 ~ ~ ~ db2 ~ ~ c2 ~ ab1] [~ ~ ab1 ~ ~ eb2 ab2 ~ ~ ~ ab1 ~ ~ c2 ~ eb2] [~ ~ eb2 ~ ~ bb1 eb2 ~ ~ ~ eb2 ~ ~ g1 ~ c2]>")',
    'const chords = note("<[ab3,c4,eb4,g4] [ab3,c4,db4,f4] [g3,bb3,c4,eb4] [g3,bb3,d4,f4]>").struct("<[~ ~ x ~ ~ ~ x ~ ~ ~ x ~ ~ x ~ ~] [~ ~ x ~ ~ x ~ ~ ~ ~ x ~ ~ ~ ~ ~] [~ ~ x ~ ~ ~ x ~ ~ x ~ ~ ~ ~ x ~] [~ ~ x ~ ~ ~ ~ ~ ~ ~ x ~ ~ x ~ ~]>")',
  ] : [`const root = note("${bass}")`, ...(config.keys ? ["const chords = " + chordNotes] : [])]),
    ...(config.hook ? [`const motif = note("${hookNotes}")`] : []), ...lines, play].join("\n");
}

export function readStudio(code: string): Sketch | undefined {
  if (!code.startsWith(prefix)) return;
  try {
    const value = sketch(JSON.parse(code.split("\n", 1)[0].slice(prefix.length)));
    if (studioCode(value) === code.trimEnd()) return value;
  } catch { /* Hand-edited code stays in the editor. */ }
}
