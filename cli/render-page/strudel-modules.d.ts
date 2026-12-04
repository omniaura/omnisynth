// Minimal ambient types for the Strudel 1.3 packages the headless render page
// imports directly. The packages ship JavaScript only.
declare module "@strudel/core" {
  const core: Record<string, any>;
  export = core;
}
declare module "@strudel/mini" {
  const mini: Record<string, any>;
  export = mini;
}
declare module "@strudel/tonal" {
  const tonal: Record<string, any>;
  export = tonal;
}
declare module "@strudel/transpiler" {
  const transpiler: Record<string, any>;
  export = transpiler;
}
declare module "@strudel/webaudio" {
  const webaudio: Record<string, any>;
  export = webaudio;
}
declare module "@strudel/soundfonts" {
  const soundfonts: Record<string, any>;
  export = soundfonts;
}
