"use strict";

// Privileged Experiment code that runs WebAssembly, judged where it runs as any other code.
this.tally = class extends ExtensionAPI {
  getAPI(context) {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const ready = WebAssembly.instantiateStreaming(
      fetch(context.extension.rootURI.resolve("experiment/tally.wasm")),
      { env: { memory } }
    );
    return {
      tally: {
        async count(text) {
          const bytes = new TextEncoder().encode(text).subarray(0, 60000);
          new Uint8Array(memory.buffer).set(bytes, 0);
          const { instance } = await ready;
          return instance.exports.count_words(0, bytes.length);
        },
      },
    };
  }
};
