// Offline sketches. The draft is the source of truth, including after undo or import.
export const styles = ["house", "broken", "gallop"] as const;
export const parts = ["kick", "snap", "hats", "bass", "keys", "hook"] as const;
export const sections = ["song", "intro", "groove", "break", "drop", "outro"] as const;
export type Sketch = {
  style: typeof styles[number]; section: typeof sections[number]; bpm: number;
  brightness: number; variation: number; levels: number[]; mute: string[]; solo: string[];
};

export function sketch(input: Partial<Sketch> = {}): Sketch {
  const { style = "house", section = "song", bpm = style === "house" ? 124 : style === "broken" ? 86 : 148,
    brightness = 55, variation = 0, levels = parts.map(() => 100), mute = [], solo = [] } = input;
  const range = (x: number, min: number, max: number) => Number.isFinite(x) && x >= min && x <= max;
  if (!styles.includes(style) || !sections.includes(section)) throw Error("Choose house, broken or gallop and a valid section.");
  if (!range(bpm, 40, 300) || !range(brightness, 0, 100) || !Number.isInteger(variation) || !range(variation, 0, 3))
    throw Error("Use BPM 40–300, brightness 0–100 and variation 0–3.");
  if (!Array.isArray(levels) || levels.length !== parts.length || !levels.every(n => range(n, 0, 150)))
    throw Error("Give six levels from 0 to 150.");
  for (const group of [mute, solo]) {
    if (!Array.isArray(group) || group.length > parts.length || !group.every(p => parts.some(part => part === p)))
      throw Error("Choose from " + parts.join(", "));
  }
  return { style, section, bpm, brightness, variation, levels, mute, solo };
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
  const voices = [
    `s("<[${kick}] [${kick}] [${kick}] [${pickup}]>").gain(.48)`,
    `stack(s("${grid(back,"white")}").hpf(1250).decay(.11).sustain(0).gain(.42), note("${grid(back,"d3")}").s("sine").decay(.085).sustain(0).gain(.29)).room(.1)`,
    `s("white*${odd ? 14 : 16}").hpf(7800).decay(".019 .013 .063 .015").sustain(0).pan(".38 .6 .52 .45").gain(".08 .031 .155 .05")`,
    `stack(root.s("sine").gain(.25), root.add(note(12)).s("triangle").fm(1.7).fmh(2).lpf(${cutoff}).gain(.16), root.add(note(24)).s("sawtooth").hpf(260).lpf(1450).gain(.34)).attack(.005).decay(.16).sustain(.5).release(.06)`,
    `note("<[ab3,c4,eb4,g4] [g3,bb3,d4,f4] [f3,ab3,c4,eb4] [g3,bb3,c4,eb4]>").s("${slow ? "triangle" : "sawtooth"}").lpf(${cutoff * .44}).attack(.06).decay(.45).sustain(.22).release(.35).room(.38).gain(.095)`,
    `note("${lead}").s("${slow ? "triangle" : "sine"}").fm(${(odd ? 2 : .6) + brightness / 28}).fmh("${odd ? "3 5 2 3" : slow ? "1 2 1 2" : "2 3 2 1.5"}").fmdecay(.09).fmsustain(.08).decay(${slow ? .47 : odd ? .155 : .21}).sustain(0).release(.12).delay(.25).delaytime(${45/bpm}).delayfeedback(.33).room(.27).gain(.31)`,
  ];
  const lines = voices.map((voice, i) => {
    const name = parts[i];
    const level = mute.includes(name) || (solo.length && !solo.includes(name)) ? 0 : levels[i] / 100;
    return `const lane${i} = ${voice}.mul(gain(${level})).orbit(${i}) // ${name}`;
  });
  const scenes = ["24", "01234", "45", "012345", "124"];
  const scene = (id: string) => "stack(" + [...id].map(i => "lane" + i).join(",") + ")";
  const play = section === "song" ?
    "arrange(" + [0,1,2,3,1,2,3,4].map(i => `[${[4,8,4,8,4][i]}, ${scene(scenes[i])}]`).join(",\n  ") + ")" :
    scene(scenes[sections.indexOf(section)-1]);
  return [prefix + JSON.stringify(config), odd ? "// @meter 7/8" : "// @meter 4/4", `setcpm(${bpm}/${odd ? 3.5 : 4})`, `const root = note("${bass}")`, ...lines, play].join("\n");
}

export function readStudio(code: string): Sketch | undefined {
  if (!code.startsWith(prefix)) return;
  try {
    const value = sketch(JSON.parse(code.split("\n", 1)[0].slice(prefix.length)));
    if (studioCode(value) === code.trimEnd()) return value;
  } catch { /* Hand-edited code stays in the editor. */ }
}
