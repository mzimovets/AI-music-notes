// Один и тот же префикс нужен в ответе API и при вычислении версии файла.
export const POLYFILL = `if (!Map.prototype.getOrInsertComputed) {
  Map.prototype.getOrInsertComputed = function(key, fn) {
    if (!this.has(key)) this.set(key, fn(key));
    return this.get(key);
  };
}
`;
