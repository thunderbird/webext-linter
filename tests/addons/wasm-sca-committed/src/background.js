// Counts the words of a text in WebAssembly. The module gets its memory and nothing else,
// and the count is only logged.
const memory = new WebAssembly.Memory({ initial: 1 });
const ready = WebAssembly.instantiateStreaming(fetch("lib/tally.wasm"), {
  env: { memory },
});

async function countWords(text) {
  const bytes = new TextEncoder().encode(text).subarray(0, 60000);
  new Uint8Array(memory.buffer).set(bytes, 0);
  const { instance } = await ready;
  return instance.exports.count_words(0, bytes.length);
}

countWords("one two three").then((words) => console.log(words));
