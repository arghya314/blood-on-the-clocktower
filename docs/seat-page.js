import { renderCallSeat } from './call-seat.js';

let dispose;
function showCurrentSeat() {
  dispose?.();
  dispose = renderCallSeat(location.hash);
}

showCurrentSeat();
window.addEventListener('hashchange', showCurrentSeat);
