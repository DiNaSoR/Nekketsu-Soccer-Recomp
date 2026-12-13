// Six unique roster rows in pitch order, followed by the two decimal
// digits of the game's tactics byte. Bits 0..1 encode a three-way choice.
export const defaultPlan=62314514;
export function validPlan(n){
  return Number.isInteger(n) && n%100<=30 && (n%100&3)!==3 &&
    String(Math.trunc(n/100)).split('').sort().join('')==='123456';
}
