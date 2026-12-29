/**
 * The producer's knowledge pack: a compact, opinionated reference the agent
 * reads at the start of every run (and can re-read via `get_knowledge`).
 * Kept short on purpose — roughly 2.5k tokens — so it fits beside the brief.
 *
 * Distilled from: Secrets of Songwriting (tension-release), Hooktheory
 * (stable/unstable degrees), Riepel (phrase symmetry), Hyperbits/EDMProd
 * (basslines, call-and-response), Myloops (trance arps), Attack Magazine
 * Beat Dissected (grooves), Roland (303 accents/slides), Toussaint
 * (Euclidean rhythms), Mixed In Key (EDM key/progression stats), iZotope /
 * Mastering The Mix (low-end), Serum/Vital guides (patch recipes).
 */

export const KNOWLEDGE = `# OmniSynth producer knowledge (read this; don't reinvent it)

## Workflow
1. Pick an arrangement template (list_library kind=arrangement, then apply_template) for the genre/energy curve — it creates sections with bars, meters and a recipe per section.
2. Pick a progression (use_progression) in the brief's key; it returns voiced chord notes per bar.
3. Drums from the pattern library (use_pattern role=kick/snare/hat…); bass/leads from patterns + patches (use_patch) — then personalise with mutate_pattern / set_evolution.
4. Say who plays where (arrange_parts, one call for the whole song), then a sidechain and one or two slow changes. Visuals last.
Prefer library material + small edits over hand-writing 64-step arrays.

## What makes it sound finished
- Six or seven rhythmic parts at the fullest point, about 30 hits a bar in all, hats included. Good songs that feel huge are mostly gaps.
- One hook of 3–5 notes, two bars long, with at least a beat of rest. A second sound answers in that rest, quieter and to one side. Everything else gets out of its way.
- Bass: 4–6 notes a bar, silent on the kick. Chords: 2–4 short stabs a bar or one held chord, not both.
- A shape that works in most styles: chords alone → groove without hook → lift without drums, hook hinted → full with hook → strip → bass and hook alone → full again, hook changed and answered → chords out.

## Keys and harmony
- EDM is ~90% minor; A/C/F#/G minor most common. One tonal center per track is normal in techno/DnB; chords change every 1–2 bars elsewhere (harmonic rhythm on beat 1).
- Go-to loops: i–VI–III–VII (epic), i–III–VII–VI (Levels), VI–VII–i–VI (brooding), i–iv–VII–III (cinematic), Andalusian i–VII–VI–V (tension; the major V is the point), Dorian i7–IV (bright minor), I–V–vi–IV (pop euphoria), one-chord drone (hypnotic).
- Color: 7ths, add9, sus2/sus4; borrow the major V (harmonic minor), ♭II (Phrygian), major IV (Dorian).
- Voicing: roots + 5ths low, 3rds/extensions an octave up (spread). Rootless or stab voicings for chords when a sub is present; never two elements below ~100 Hz. Bass octave 1–2, chords 3–4, leads 4–5.

## Melody and hooks
- Build from a 2–5 note motif; develop by repetition, sequence (step up/down), inversion, rhythmic displacement, augmentation — not a new idea every bar.
- Phrases: 4 and 8 bars; call (ends on 2 or 5, unresolved) → response (lands on 1 or 3). Rests make hooks.
- Contour: arch or wave; steps for singability, one leap (4th/6th/8ve) at the emotional peak, then step back.
- Stable tones = chord tones; 2/4/6 resolve down, 7 resolves up. Unstable on strong beats = tension; resolve into the next bar.
- Counter-melody: other register, rhythmically offset (active when the lead rests), contrary motion, chord tone on strong beats.
- Arps: root-5-8-5 (classic pluck, gate ~50%), 1-3-5-8 ascending with octave jump every 2 bars (rolling, gate 85%); make one note per bar an 8n so it reads as composed.

## Bass
- Root on the kick; 5th/octave for movement; ≤3 pitches for dark genres (one-note basslines work). Rhythm either locks with the kick or answers it — not both busy.
- House: root on offbeat 8ths (kick owns the downbeat). Disco: root/octave bounce. Trance: offbeat rolling. DnB: long Reese notes with glide, movement from LFO on cutoff. Dubstep: write the wobble rhythm against the drums; LFO 4n=slow, 8n=classic wub, 16n=talking; double the rate in the last 2 bars of a build.
- 303: velocity 0.6 normal / 1.0 accents (accent before a kick = bounce), slide on every 3rd–4th note, octave jumps, resonance high, cutoff low.
- Rap arrangement: 4 or 5 parts are enough. The melody is a 2-bar minor motif looped with holes for a voice, and the 808 is the second melody: it moves with the chords and stops for a bar now and then. Hook within 8 bars; the verse loses the melody’s top layer, or the drums for a bar; mute everything but the melody for the last beat before the hook returns. Choose one: melodic (130–145, wet bells and pads), rage, plugg (soft bells, muffled clap) or drill (140–145, sliding 808).
- 808 (trap/drill): the kick is the bassline; notes F0–A#1; slide between notes; drill puts the second hit on the and-a of 3 (step 11).

## Drums and groove (16n grid, 1 bar)
- House/techno: kick 1,5,9,13; clap 5,13; open hat 3,7,11,15; closed 16ths at ~50% velocity with accents. Techno darker: clap only on 13; add ride 16ths; 3- and 5-step perc cycles for hypnosis.
- DnB (174): kick 1 and 11; snare 5,13; quiet 16th hat pickups on 8/16; ghost snare after offbeat hats.
- Dubstep/halftime (140): kick 1, snare 9 (beat 3); hats keep the 140 pulse; 2-bar loop with bar-2 variation and fills.
- Trap/rap (130–150): studio-kick-trap on the 808's main hits, studio-808 as the bassline, studio-snare-trap + studio-clap-dry on 9, studio-hat-trap 8ths. Rolls are events, not a constant: ratchet 2 (32nds) or 3 (triplet) for 1–2 steps before a snare or phrase end, velocity rising into it; leave gaps; no swing. 808: 2–4 hits a bar, long then short, one slide (slide 0.06–0.12, up an octave or 5th) every second bar. One dark, sparse melody (studio-bell-dark, real-piano, real-flute, real-nylon-guitar) of 2–4 bars in minor, with room for a vocal. If it needs a pad, studio-pad-dusk or studio-pad-choir, quiet and under the melody.
- Rage (145–165): studio-808-hard, studio-kick-trap, snare 9, and one studio-lead-rage riff or stab loop; no pads, few parts, hook in by bar 3. Use one 808 per section: clean studio-808 in the verse, studio-808-hard in the hook.
- UKG 2-step (130–135): kick 1 and 11, snare 5,13, swung 16th hats (~60%, nudge +20 ms on offbeat 16ths), scattered rims.
- Footwork (160): tresillo kick runs, pitched 808 toms, triplet feel.
- Euclid: E(3,8) tresillo, E(5,8) cinquillo, E(7,12) bembé, E(5,16) bossa, E(3,7)=7/8 as 2+2+3, E(4,9) aksak. Odd meters: 7/8 (2+2+3 or 3+2+2), 5/4 (3+2), 11/8 (3+3+3+2) — anchors on the group starts.
- Humanize: velocity ±0.1, nudge ±8 ms on hats; swing only for house/garage/hip-hop, never for trap rolls.

## Arrangement
- Phrases of 8/16/32 bars; changes on 8-bar boundaries. Club ABAB: intro 16–32 (DJ-friendly), build 8–16, drop 16–32, breakdown 16, build, drop 2 longer, outro 16. Bass music: drop at bar 32; drops are 3 statements of the bass idea. Techno: no hard drop, themes recur, continuous evolution. Pop/synthwave: verse/chorus, 4-bar intro.
- Tension tools: filter opening over a build, snare roll (ratchet 2→4), riser cutoff automation, probability erosion, 1 bar of silence before a drop. Release: the hook returns with the low end. One new thing is enough.

## Mix (dB, Tone.js volume)
- Start studio-* and real-* sounds at the volume list_library shows, then move by 1–3 dB: hook, kick and backbeat lead, pads and answers sit 3–6 dB under their suggestion. Master: compressor (−14 thr, 3:1, attack 0.02) → saturation (order 3, wet 0.15) → gain (1.5–2) → limiter (−1). A limiter alone does not make a mix louder; the gain before it does.
- Clear is the default. Only darken when the artist asks for lo-fi, dusty, dark or muffled. A low-pass is for making room (bass, pads) or for movement, never a habit: leave hats, cymbals, shakers, claps and snares open (no low-pass under 12 kHz), and leads and keys open to 6 kHz or more. Something must carry 5 kHz and up in every full section.
- One idea per register. When two parts share a register and rhythm, move one an octave, thin it with a high-pass, or drop it. Eight parts that each have a job beat twelve that blur.
- Place every part: kick, snare, bass and lead at pan 0; hats 0.25, shaker/perc −0.35, chords −0.3 against a pad, pluck or counter-melody +0.3. A song with every pan at 0 is mono.
- check_mix aims: about −16 to −13 LUFS in the fullest section, top −12 to −19 dB, width −10 to −18 dB.
- Low end: one element below 100 Hz; kick 50–60 Hz, bass an octave above or ducked (follower on kick, invert, depth 8–12 dB). High-pass pads/chords at ~120 Hz (filter highpass). Keep bass/kick mono (pan 0); pads/arps wide.
- Movement beats loudness: a static loop at −6 is worse than an evolving one at −9.

## Sound design shortcuts (instrument ids, ready for add_track)
studio-* are layered, stereo and finished; real-* are recordings of real instruments. Start with these and leave them alone: they need no extra reverb, widener, saturation or compression to sound done. Do not rebuild one with create_patch, and do not use older names (kick-909, keys-rhodes, organ…) in new parts.
Drums: studio-kick-punch (pop, house), studio-kick-deep (soft, deep), studio-kick-hard (techno), studio-kick-tight (garage, DnB, funk), studio-kick-trap (rap), studio-808 and the clipped studio-808-hard (play either as the bassline), studio-snare-crack, studio-snare-fat, studio-snare-trap, studio-clap, studio-clap-dry (rap), studio-snap, studio-hat, studio-hat-trap (rolls), studio-open-hat, studio-ride, studio-crash, studio-shaker, studio-hand-drum, kick-rumble, tom-808. Acoustic kit: real-kick, real-snare, real-rim, real-hat, real-open-hat, real-claps, real-shaker, real-tambourine.
Bass: studio-bass-sub, studio-bass-round (warm), studio-bass-pluck (bouncy), studio-bass-reese, studio-bass-growl, real-electric-bass, real-upright-bass; bass-303 and bass-303-square for acid.
Keys and chords: real-grand, studio-keys-tines (electric piano), studio-keys-velvet (soft saw chords), studio-keys-organ, studio-chord-stab, studio-supersaw, studio-brass, real-brass-section; real-piano is a deliberately dark, muffled upright for lo-fi.
Pads: studio-pad-warm, studio-pad-dusk (dark), studio-pad-choir, studio-pad-glass, real-strings.
Leads, plucks and bells: studio-lead-ember, studio-lead-reed, studio-pluck-prism, studio-pluck-saw, studio-lead-rage (distorted), studio-bell-glass, studio-bell-dark, real-nylon-guitar, real-electric-guitar, real-vibraphone, real-flute, real-saxophone; lead-hoover and lead-acid-sq for rave and acid. FX: studio-impact, fx-riser-noise, texture-rain.
Match the world: acoustic, soul, jazz, lo-fi and ballads lean on real-*; electronic styles on studio-*; one or two real instruments make an electronic track feel expensive. Velocity changes the tone, not only the level, so vary it: ghost notes near 0.25, accents near 0.9.
Fork a library patch with create_patch when you need a variant; keep its mix guidance.`;

export const KNOWLEDGE_TOKENS_ESTIMATE = Math.round(KNOWLEDGE.length / 4);
