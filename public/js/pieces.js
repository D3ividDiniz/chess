export function pieceSvg({ color, type }) {
  return `<img class="piece-art" src="/pieces/${color}${type.toUpperCase()}.svg" alt="" draggable="false">`;
}
