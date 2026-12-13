/* global registerProcessor, AudioWorkletProcessor */
/**
 * Recording tap (audio/recorder.js): posts each 128-frame block of its input, per channel.
 * Runs in the AudioWorklet scope.
 */
class Musica1Recorder extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input.length) this.port.postMessage(input.map((ch) => ch.slice(0)));
    return true;
  }
}
registerProcessor('musica1-recorder', Musica1Recorder);
