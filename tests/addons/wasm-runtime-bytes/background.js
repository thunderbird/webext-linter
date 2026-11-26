// Counts the words of a text in WebAssembly. The module is small, so its bytes are kept here
// rather than in a file. It gets its memory and nothing else, and the count is only logged.
const memory = new WebAssembly.Memory({ initial: 1 });
const MODULE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 12, 2, 96, 1, 127, 1, 127,
  96, 2, 127, 127, 1, 127, 2, 15, 1, 3, 101, 110, 118, 6, 109, 101,
  109, 111, 114, 121, 2, 0, 1, 3, 3, 2, 0, 1, 7, 15, 1, 11,
  99, 111, 117, 110, 116, 95, 119, 111, 114, 100, 115, 0, 1, 10, 99, 2,
  25, 0, 32, 0, 65, 32, 70, 32, 0, 65, 9, 70, 114, 32, 0, 65,
  10, 70, 32, 0, 65, 13, 70, 114, 114, 11, 71, 1, 4, 127, 32, 0,
  32, 1, 106, 33, 2, 2, 64, 3, 64, 32, 0, 32, 2, 79, 13, 1,
  32, 0, 45, 0, 0, 33, 5, 32, 5, 16, 0, 4, 64, 65, 0, 33,
  4, 5, 32, 4, 69, 4, 64, 32, 3, 65, 1, 106, 33, 3, 65, 1,
  33, 4, 11, 11, 32, 0, 65, 1, 106, 33, 0, 12, 0, 11, 11, 32,
  3, 11,
]);
const ready = WebAssembly.instantiate(MODULE, { env: { memory } });

async function countWords(text) {
  const bytes = new TextEncoder().encode(text).subarray(0, 60000);
  new Uint8Array(memory.buffer).set(bytes, 0);
  const { instance } = await ready;
  return instance.exports.count_words(0, bytes.length);
}

countWords("one two three").then((words) => console.log(words));
