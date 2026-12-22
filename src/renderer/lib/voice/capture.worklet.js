/* global AudioWorkletProcessor, registerProcessor, currentFrame, sampleRate */
// Collects the microphone into mono Float32 chunks and posts them to the main thread, where they are fed to the speech
// recognizer (100 ms of 16 kHz, 1600 samples, unless the node asks for another size). Each chunk says where it ends on the
// clock of the audio context, so that a page that was busy knows how long ago it was heard.
class BeekeeperCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.chunk = new Float32Array(options?.processorOptions?.chunkSamples ?? 1600);
    this.filled = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      let offset = 0;
      while (offset < channel.length) {
        const count = Math.min(channel.length - offset, this.chunk.length - this.filled);
        this.chunk.set(channel.subarray(offset, offset + count), this.filled);
        this.filled += count;
        offset += count;
        if (this.filled === this.chunk.length) {
          const copy = this.chunk.slice(0);
          this.port.postMessage({ samples: copy, end: (currentFrame + offset) / sampleRate }, [
            copy.buffer,
          ]);
          this.filled = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('beekeeper-capture', BeekeeperCaptureProcessor);
