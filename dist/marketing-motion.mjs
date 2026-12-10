const target=document.querySelector('#react-bits-floor');
const canEnhance=matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
if(target&&canEnhance.matches) {
  import('./react-bits-floor.mjs')
    .then(({mountReactBitsFloor})=>mountReactBitsFloor(target))
    .catch(()=>{
      // The static product preview remains available if the enhancement cannot load.
    });
}
