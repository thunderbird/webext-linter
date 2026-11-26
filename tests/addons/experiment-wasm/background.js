// Counts the words of a text twice: in the Experiment, and in WebAssembly here, in the
// WebExtension code.
const memory = new WebAssembly.Memory({ initial: 1 });
const ready = WebAssembly.instantiateStreaming(fetch("counter.wasm"), {
  env: { memory },
});

async function countHere(text) {
  const bytes = new TextEncoder().encode(text).subarray(0, 60000);
  new Uint8Array(memory.buffer).set(bytes, 0);
  const { instance } = await ready;
  return instance.exports.count_words(0, bytes.length);
}

browser.tally.count("one two three").then((words) => console.log(words));
countHere("one two three").then((words) => console.log(words));
