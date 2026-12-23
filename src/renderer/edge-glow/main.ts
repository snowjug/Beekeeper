import { getBridge } from '@renderer/lib/bridge';
import { AURA, SHINE, softEdgeUrl } from './mask';

const bridge = getBridge('edgeGlow');
const frame = document.getElementById('frame');

/** The soft shape of the light is drawn for the size of this screen, and drawn again when the window is given another size. */
function shape(): void {
  for (const [selector, edges] of [
    ['.aura', AURA],
    ['.shine', SHINE],
  ] as const) {
    const layer = document.querySelector<HTMLElement>(selector);
    if (layer) layer.style.maskImage = softEdgeUrl(window.innerWidth, window.innerHeight, edges);
  }
}

shape();
window.addEventListener('resize', shape);

/** The glow window only reacts to state events; it never accepts input. */
bridge.on('glow:state', ({ active, theme }) => {
  document.documentElement.dataset['theme'] = theme;
  if (frame) frame.dataset['active'] = String(active);
});
