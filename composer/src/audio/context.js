/** The single shared AudioContext for playback and decoding. */
const Ctx = window.AudioContext || window.webkitAudioContext;
export const audioCtx = new Ctx();
