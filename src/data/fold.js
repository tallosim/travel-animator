// Plain JavaScript because the data scripts use it too: names must be folded alike on both sides.
/** Lower case without accents or punctuation, so that "Győr" and "gyor" match. @param {string} s */
export const fold = (s) =>
  s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/ß/g, 'ss').replace(/ł/g, 'l').replace(/đ/g, 'd').replace(/ı/g, 'i').replace(/þ/g, 'th').replace(/ð/g, 'd').replace(/œ/g, 'oe')
    .replace(/[-'’‘ʼ`".,()/]/g, ' ').replace(/\s+/g, ' ').trim();
