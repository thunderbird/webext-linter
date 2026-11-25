// Counts the vowels in a buffer.
int count_vowels(const char *text, int len) {
  int n = 0;
  for (int i = 0; i < len; i++) {
    char c = text[i] | 0x20;
    n += c == 'a' || c == 'e' || c == 'i' || c == 'o' || c == 'u';
  }
  return n;
}
