// NextAuth требует конечный maxAge и создаёт Expires через Date.now() + maxAge.
// Используем верхнюю границу четырёхзначного года HTTP с запасом на аптайм.
// Браузер вправе ограничить cookie раньше. Автономное чтение от неё не зависит.
export const sessionMaxAge = Math.floor((Date.UTC(9998, 0, 1) - Date.now()) / 1000);
